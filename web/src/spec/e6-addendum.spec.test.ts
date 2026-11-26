/**
 * E6 addendum spec tests, A1..A4 (docs/SPEC.md "E6 addendum: one push per step"). One test per must-succeed /
 * must-fail case, named after its rule. These tests ARE the spec: never edit them to match the code; a wrong test
 * is a spec change and needs the owner's approval.
 *
 * Every test imports the module it needs itself, so a module that does not exist yet fails only its own tests.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Address, Hex } from "viem";
import { describe, expect, it } from "vitest";

import { NO_SEAT, Phase } from "@/chain/reads";
import { ALICE, BOB } from "@/lib/fixtures";

/* eslint-disable @typescript-eslint/no-explicit-any */

const CAROL = "0x3333333333333333333333333333333333333333" as Address;
const PLAYERS = [ALICE, BOB] as const;
const HASH = `0x${"ab".repeat(32)}` as Hex;
const H = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;

const REVERTED = {
  kind: "revertedOnchain",
  message: "The transaction was mined but reverted. The table may have moved on.",
} as const;
const WRONG_PHASE = {
  kind: "contract",
  name: "WrongPhase",
  args: [13n, 2, 3],
  silent: true,
  message: "The table already moved on. Refreshing.",
} as const;
const NOT_CANCELLABLE = {
  kind: "contract",
  name: "NotCancellable",
  args: [13n, 5],
  silent: true,
  message: "This table cannot be cancelled any more: it already moved on.",
} as const;
const SECOND = " Your transaction arrived second and reverted. It cost a little gas; no chips were lost.";

type Step = "deal" | "reveal" | "cancel" | "claimTimeout";

/** Fake chain, KMS and wallet with a call log. Phases and heads are consumed in call order. */
function fake(opts: {
  step: Step;
  phases: number[];
  heads?: bigint[];
  seenBlock?: bigint;
  simulate?: { ok: true } | { ok: false; error: unknown };
  send?: { ok: true } | { ok: false; error: unknown; minedBlock?: bigint };
  who?: { event: string; from: string } | null;
}) {
  const order: string[] = [];
  const tableAt: bigint[] = [];
  const simulateAt: bigint[] = [];
  const sent: any[] = [];
  const heads = [...(opts.heads ?? [100n, 105n, 110n])];
  const phases = [...opts.phases];
  let lastPhase = phases[phases.length - 1];
  const deps = {
    step: opts.step,
    tableId: 13n,
    players: PLAYERS,
    seenBlock: opts.seenBlock ?? 0n,
    readHead: async () => {
      order.push("head");
      return heads.shift() ?? 999n;
    },
    readTableAt: async (block: bigint) => {
      order.push(`table@${block}`);
      tableAt.push(block);
      const phase = phases.length > 0 ? phases.shift() : lastPhase;
      lastPhase = phase;
      return { phase };
    },
    readHandlesAt: async (block: bigint) => {
      order.push(`handles@${block}`);
      return [H(1), H(2)];
    },
    publicDecrypt: async () => {
      order.push("decrypt");
      return { abiEncoded: "0x01" as Hex, proof: "0x02" as Hex };
    },
    simulateAt: async (_write: unknown, block: bigint) => {
      order.push(`simulate@${block}`);
      simulateAt.push(block);
      return opts.simulate ?? { ok: true as const };
    },
    send: async (write: unknown) => {
      order.push("send");
      sent.push(write);
      return opts.send ?? { ok: true as const };
    },
    whoMoved: async () => opts.who ?? null,
  };
  return { deps, order, tableAt, simulateAt, sent };
}

async function runAdvance(deps: unknown) {
  const mod = (await import("@/lib/advance")) as any;
  return mod.runAdvance(deps);
}

// ---- E6-A1 ---------------------------------------------------------------------------------------------------
describe("E6-A1: re-check at the head before the wallet prompt", () => {
  it("E6-A1: re-check at the chain head right before the wallet prompt", async () => {
    const f = fake({ step: "deal", phases: [Phase.AwaitingPaidProof, Phase.AwaitingPaidProof], heads: [100n, 105n] });
    const out = await runAdvance(f.deps);
    // The second head is read AFTER the slow KMS decrypt; the table read and the simulation use that head.
    expect(f.order).toEqual([
      "head",
      "table@100",
      "handles@100",
      "decrypt",
      "head",
      "table@105",
      "simulate@105",
      "send",
    ]);
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toMatchObject({ functionName: "startGame", args: [13n, "0x01", "0x02"] });
    expect(out).toMatchObject({ result: "done", tone: "ok", sent: true });

    const r = fake({ step: "reveal", phases: [Phase.AwaitingReveal, Phase.AwaitingReveal], heads: [200n, 201n] });
    await runAdvance(r.deps);
    expect(r.simulateAt).toEqual([201n]);
    expect(r.sent[0]).toMatchObject({ functionName: "finalizeReveal" });
  });

  it("E6-A1: never reads below a block this tab has seen", async () => {
    const f = fake({
      step: "deal",
      phases: [Phase.AwaitingPaidProof, Phase.AwaitingPaidProof],
      heads: [100n, 101n],
      seenBlock: 120n,
    });
    await runAdvance(f.deps);
    expect(f.tableAt).toEqual([120n, 120n]);
    expect(f.simulateAt).toEqual([120n]);
  });

  it("E6-A1: phase moved means no prompt", async () => {
    // Moved during the KMS decrypt.
    const during = fake({
      step: "deal",
      phases: [Phase.AwaitingPaidProof, Phase.Bidding],
      who: { event: "GameStarted", from: ALICE },
    });
    const out = await runAdvance(during.deps);
    expect(during.sent).toHaveLength(0);
    expect(during.order).not.toContain("simulate@105");
    expect(out).toEqual({
      result: "alreadyDone",
      tone: "neutral",
      sent: false,
      message: "Seat 1 already dealt the dice.",
    });

    // Moved before we started: no decrypt either.
    const before = fake({
      step: "reveal",
      phases: [Phase.Settled],
      who: { event: "RoundRevealed", from: BOB },
    });
    const out2 = await runAdvance(before.deps);
    expect(before.order).not.toContain("decrypt");
    expect(before.sent).toHaveLength(0);
    expect(out2).toEqual({
      result: "alreadyDone",
      tone: "neutral",
      sent: false,
      message: "Seat 2 already revealed the dice.",
    });
  });

  it("E6-A1: simulation says already moved means no prompt", async () => {
    const deal = fake({
      step: "deal",
      phases: [Phase.AwaitingPaidProof, Phase.AwaitingPaidProof],
      simulate: { ok: false, error: WRONG_PHASE },
      who: { event: "GameStarted", from: BOB },
    });
    const out = await runAdvance(deal.deps);
    expect(deal.sent).toHaveLength(0);
    expect(out).toEqual({
      result: "alreadyDone",
      tone: "neutral",
      sent: false,
      message: "Seat 2 already dealt the dice.",
    });

    const cancel = fake({
      step: "cancel",
      phases: [Phase.AwaitingReveal],
      simulate: { ok: false, error: NOT_CANCELLABLE },
      who: { event: "TableCancelled", from: ALICE },
    });
    const out2 = await runAdvance(cancel.deps);
    expect(cancel.sent).toHaveLength(0);
    expect(out2).toMatchObject({
      result: "alreadyDone",
      tone: "neutral",
      message: "Seat 1 already cancelled the table.",
    });
  });

  it("E6-A1: other simulation error is an error and no prompt", async () => {
    const f = fake({
      step: "deal",
      phases: [Phase.AwaitingPaidProof, Phase.AwaitingPaidProof],
      simulate: { ok: false, error: { kind: "unknown", message: "Something went wrong. Press again.", detail: "x" } },
    });
    const out = await runAdvance(f.deps);
    expect(f.sent).toHaveLength(0);
    expect(out).toEqual({
      result: "failed",
      tone: "error",
      sent: false,
      message: "Something went wrong. Press again.",
    });
  });

  it("E6-A1: cancel and claim timeout re-check too", async () => {
    const cancel = fake({ step: "cancel", phases: [Phase.AwaitingPaidProof], heads: [300n] });
    expect(await runAdvance(cancel.deps)).toMatchObject({ result: "done", sent: true });
    expect(cancel.order).toEqual(["head", "table@300", "simulate@300", "send"]);
    expect(cancel.sent[0]).toMatchObject({ functionName: "cancel", args: [13n] });

    const claim = fake({ step: "claimTimeout", phases: [Phase.Bidding], heads: [400n] });
    expect(await runAdvance(claim.deps)).toMatchObject({ result: "done", sent: true });
    expect(claim.sent[0]).toMatchObject({ functionName: "claimTurnTimeout", args: [13n] });

    // The turn player called LIAR! before the timeout claim: nothing is sent.
    const late = fake({
      step: "claimTimeout",
      phases: [Phase.AwaitingReveal],
      who: { event: "LiarCalled", from: BOB },
    });
    const out = await runAdvance(late.deps);
    expect(late.sent).toHaveLength(0);
    expect(out).toEqual({
      result: "alreadyDone",
      tone: "neutral",
      sent: false,
      message: "Seat 2 already called LIAR!",
    });

    const gone = fake({ step: "cancel", phases: [Phase.Cancelled], who: { event: "TableCancelled", from: BOB } });
    expect(await runAdvance(gone.deps)).toMatchObject({ result: "alreadyDone", sent: false });
    expect(gone.sent).toHaveLength(0);
  });
});

// ---- E6-A2 ---------------------------------------------------------------------------------------------------
describe("E6-A2: mined revert after someone else moved the table", () => {
  it("E6-A2: mined revert after the phase moved is already done by seat N", async () => {
    const f = fake({
      step: "deal",
      phases: [Phase.AwaitingPaidProof, Phase.AwaitingPaidProof, Phase.Bidding],
      heads: [100n, 105n, 125n],
      send: { ok: false, error: REVERTED, minedBlock: 130n },
      who: { event: "GameStarted", from: ALICE.toLowerCase() },
    });
    const out = await runAdvance(f.deps);
    expect(out).toEqual({
      result: "alreadyDone",
      tone: "neutral",
      sent: true,
      message: `Seat 1 already dealt the dice.${SECOND}`,
    });
    // Re-read at a block >= the revert's block (the head of 125 is older than the receipt).
    expect(f.tableAt[f.tableAt.length - 1]).toBeGreaterThanOrEqual(130n);

    const reveal = fake({
      step: "reveal",
      phases: [Phase.AwaitingReveal, Phase.AwaitingReveal, Phase.Settled],
      send: { ok: false, error: REVERTED, minedBlock: 140n },
      who: { event: "RoundRevealed", from: ALICE },
    });
    expect((await runAdvance(reveal.deps)).message).toBe(`Seat 1 already revealed the dice.${SECOND}`);

    const claim = fake({
      step: "claimTimeout",
      phases: [Phase.Bidding, Phase.Settled],
      send: { ok: false, error: REVERTED, minedBlock: 150n },
      who: { event: "TurnTimedOut", from: BOB },
    });
    expect((await runAdvance(claim.deps)).message).toBe(`Seat 2 already claimed the timeout.${SECOND}`);
  });

  it("E6-A2: pusher not seated or unknown", async () => {
    const spectator = fake({
      step: "deal",
      phases: [Phase.AwaitingPaidProof, Phase.AwaitingPaidProof, Phase.Bidding],
      send: { ok: false, error: REVERTED, minedBlock: 130n },
      who: { event: "GameStarted", from: CAROL },
    });
    expect((await runAdvance(spectator.deps)).message).toBe(`A spectator already dealt the dice.${SECOND}`);

    const unknown = fake({
      step: "deal",
      phases: [Phase.AwaitingPaidProof, Phase.AwaitingPaidProof, Phase.Bidding],
      send: { ok: false, error: REVERTED, minedBlock: 130n },
      who: null,
    });
    const out = await runAdvance(unknown.deps);
    expect(out).toMatchObject({ result: "alreadyDone", tone: "neutral", sent: true });
    expect(out.message).toBe(`Someone already dealt the dice.${SECOND}`);
  });

  it("E6-A2: mined revert with the phase unchanged stays an error", async () => {
    const f = fake({
      step: "deal",
      phases: [Phase.AwaitingPaidProof, Phase.AwaitingPaidProof, Phase.AwaitingPaidProof],
      send: { ok: false, error: REVERTED, minedBlock: 130n },
      who: { event: "GameStarted", from: ALICE },
    });
    const out = await runAdvance(f.deps);
    expect(out).toMatchObject({ result: "failed", tone: "error", sent: true });
    expect(out.message).toMatch(/reverted/i);
    expect(out.message).not.toMatch(/already/i);
  });

  it("E6-A2: transaction status is neutral while checking and for already done", async () => {
    const q = (await import("@/chain/txQueue")) as any;
    const toPending = (advancing: boolean) => {
      let s = q.txReducer(q.initialTxState, { type: "start", label: "Deal the dice", advancing });
      s = q.txReducer(s, { type: "simulated" });
      s = q.txReducer(s, { type: "estimated", gas: 5_000_000n });
      s = q.txReducer(s, { type: "submitted", hash: HASH });
      return q.txReducer(s, { type: "mined", blockNumber: 130n, success: false });
    };

    // A phase-advancing step: mined revert -> "checking" (neutral, still holding the one-write lock).
    const checking = toPending(true);
    expect(checking.status).toBe("checking");
    expect(q.txStatusTone(checking)).toBe("neutral");
    expect(q.isBusy(checking)).toBe(true);

    const done = q.txReducer(checking, { type: "alreadyDone", message: `Seat 1 already dealt the dice.${SECOND}` });
    expect(done).toMatchObject({
      status: "alreadyDone",
      hash: HASH,
      message: `Seat 1 already dealt the dice.${SECOND}`,
    });
    expect(q.txStatusTone(done)).toBe("neutral");
    expect(q.isBusy(done)).toBe(false);

    const failed = q.txReducer(checking, { type: "revertConfirmed" });
    expect(failed).toMatchObject({ status: "reverted", error: { kind: "revertedOnchain" } });
    expect(q.txStatusTone(failed)).toBe("error");

    // Any other write keeps the E5 behaviour: a mined revert is an error at once.
    const plain = toPending(false);
    expect(plain.status).toBe("reverted");
    expect(q.txStatusTone(plain)).toBe("error");
  });
});

// ---- E6-A3 ---------------------------------------------------------------------------------------------------
describe("E6-A3: who goes first", () => {
  it("E6-A3: the waiting viewer is told who goes first", async () => {
    const { pushWait } = (await import("@/lib/pusher")) as any;

    expect(pushWait({ step: "deal", mySeat: 1, botSeat: null, elapsedSeconds: 5 })).toMatchObject({
      waitSeconds: 20,
      remainingSeconds: 15,
      firstSeat: 0,
      text: "Seat 1 deals first. If the table has not moved in 15 s, you can deal.",
    });
    expect(pushWait({ step: "deal", mySeat: 0, botSeat: null, elapsedSeconds: 0 })).toMatchObject({
      waitSeconds: 0,
      remainingSeconds: 0,
      firstSeat: 0,
      text: "You deal first.",
    });
    // Wait over: never a negative time.
    const over = pushWait({ step: "reveal", mySeat: 2, botSeat: null, elapsedSeconds: 55 });
    expect(over).toMatchObject({ waitSeconds: 40, remainingSeconds: 0, firstSeat: 0 });
    expect(over.text).toBe("Seat 1 reveals first. The table has not moved, so you can reveal now.");
    // The bot is seated: it goes first, humans wait 60 s.
    expect(pushWait({ step: "deal", mySeat: 0, botSeat: 1, elapsedSeconds: 10 })).toMatchObject({
      waitSeconds: 60,
      remainingSeconds: 50,
      firstSeat: 1,
      text: "The bot deals first. If the table has not moved in 50 s, you can deal.",
    });
    // Spectators wait 90 s.
    expect(pushWait({ step: "reveal", mySeat: NO_SEAT, botSeat: null, elapsedSeconds: 0 })).toMatchObject({
      waitSeconds: 90,
      remainingSeconds: 90,
      firstSeat: 0,
      text: "Seat 1 reveals first. If the table has not moved in 90 s, you can reveal.",
    });
    // Never "is sending", never a negative number, the first pusher is never told to wait for itself.
    for (const elapsed of [0, 10, 30, 100, 1000]) {
      for (const mySeat of [0, 1, 2, 3, NO_SEAT]) {
        const w = pushWait({ step: "deal", mySeat, botSeat: null, elapsedSeconds: elapsed });
        expect(w.remainingSeconds).toBeGreaterThanOrEqual(0);
        expect(w.text).not.toMatch(/-\d|is sending|is dealing/i);
        if (mySeat === 0) expect(w.text).toBe("You deal first.");
      }
    }
  });
});

// ---- E6-A4 ---------------------------------------------------------------------------------------------------
describe("E6-A4: no placeholder", () => {
  it("E6-A4: settled text is final", async () => {
    const { roomView } = (await import("@/lib/tableRoom")) as any;
    expect(roomView(Phase.Settled)).toEqual({ kind: "over", text: "This round is over." });
  });

  it("E6-A4: no next-update placeholder anywhere", async () => {
    const { roomView } = (await import("@/lib/tableRoom")) as any;
    for (const phase of [0, 1, 2, 3, 4, 5, 6, 7, 99]) {
      expect(JSON.stringify(roomView(phase)), `phase ${phase}`).not.toMatch(/next update/i);
    }
    // No user-visible source text either (tests excluded).
    const SRC = fileURLToPath(new URL("..", import.meta.url));
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((f) => {
        const p = join(dir, f);
        return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f) ? [p] : [];
      });
    for (const p of files(SRC)) {
      expect(readFileSync(p, "utf8"), p).not.toMatch(/next update/i);
    }
  });
});
