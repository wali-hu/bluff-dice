/**
 * E6-A5 spec tests (docs/SPEC.md "E6-A5: Findings fixed before the wallet retest", approved 2026-11-26). These
 * tests ARE the spec: never edit them to match the code; a wrong test is a spec change and needs the owner's OK.
 *
 * Every test imports the module it needs itself, so a missing export fails only its own tests.
 */
import type { Address, Hex } from "viem";
import { describe, expect, it } from "vitest";

import { decodeGameLogs } from "@/chain/logs";
import { Phase } from "@/chain/reads";
import { toTxError } from "@/lib/errors";
import { ALICE, BOB, gameEventLog } from "@/lib/fixtures";

/* eslint-disable @typescript-eslint/no-explicit-any */

const PLAYERS = [ALICE, BOB] as const;
const OTHER_CONTRACT = "0x9999999999999999999999999999999999999999" as Address;
const TX = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const H = (n: number) => `0x${n.toString(16).padStart(64, "f")}` as Hex;
const REVERTED = {
  kind: "revertedOnchain",
  message: "The transaction was mined but reverted. The table may have moved on.",
};
const SECOND = " Your transaction arrived second and reverted. It cost a little gas; no chips were lost.";
const DROPPED =
  "already tried to deal: anyone who had not paid was dropped, so no dice were dealt and the table is open again.";
const GENERIC = toTxError(new Error("RPC down")).message;
const UNCHECKED = "Could not check who moved the table; it may already be done.";

type Step = "deal" | "reveal" | "cancel" | "claimTimeout";

function fake(opts: {
  step: Step;
  phases: number[];
  send?: unknown;
  who?: unknown;
  readTableAt?: (block: bigint) => Promise<{ phase: number }>;
  readHead?: () => Promise<bigint>;
}) {
  const phases = [...opts.phases];
  let last = phases[phases.length - 1];
  const calls = { send: 0, decrypt: 0 };
  const deps = {
    step: opts.step,
    tableId: 13n,
    players: PLAYERS,
    seenBlock: 0n,
    readHead: opts.readHead ?? (async () => 100n),
    readTableAt:
      opts.readTableAt ??
      (async () => {
        if (phases.length > 0) last = phases.shift() as number;
        return { phase: last };
      }),
    readHandlesAt: async () => [H(1), H(2)],
    publicDecrypt: async () => {
      calls.decrypt++;
      return { abiEncoded: "0x01" as Hex, proof: "0x02" as Hex };
    },
    simulateAt: async () => ({ ok: true as const }),
    send: async () => {
      calls.send++;
      return opts.send ?? { ok: true as const };
    },
    whoMoved: async () => opts.who ?? null,
  };
  return { deps, calls };
}

async function runAdvance(deps: unknown) {
  const mod = (await import("@/lib/advance")) as any;
  return mod.runAdvance(deps);
}

describe("E6-A5: findings fixed before the wallet retest", () => {
  it("E6-A5: one press, one action", async () => {
    const { advanceLock } = (await import("@/lib/advance")) as any;
    expect(typeof advanceLock?.run, "advanceLock.run").toBe("function");
    let release: (v: string) => void = () => {};
    const first = advanceLock.run(() => new Promise<string>((r) => (release = r)));

    // While the first step runs (including its "checking"), any other press does nothing at all.
    let secondRan = 0;
    for (let i = 0; i < 4; i++) {
      expect(
        await advanceLock.run(async () => {
          secondRan++;
          return "second";
        }),
      ).toBeNull();
    }
    expect(secondRan).toBe(0);

    release("first");
    expect(await first).toBe("first");

    // Free again afterwards, also after a step that threw.
    await expect(
      advanceLock.run(async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await advanceLock.run(async () => "third")).toBe("third");
  });

  it("E6-A5: the notice reads only this step's own events, after the step started", async () => {
    const { pickMover } = (await import("@/lib/advance")) as any;
    expect(typeof pickMover, "pickMover").toBe("function");
    const foreign = {
      ...gameEventLog(
        "RoundRevealed",
        { tableId: 13n, round: 1, loser: BOB, count: 3, quantity: 3, face: 5 },
        12n,
        TX(4),
      ),
      address: OTHER_CONTRACT,
    };
    const logs = decodeGameLogs([
      // An older round's reveal: before this step started.
      gameEventLog(
        "RoundRevealed",
        { tableId: 13n, round: 0, loser: ALICE, count: 1, quantity: 2, face: 6 },
        5n,
        TX(1),
      ),
      // The reveal step starts here.
      gameEventLog(
        "LiarCalled",
        { tableId: 13n, round: 1, caller: ALICE, bidder: BOB, quantity: 3, face: 5, revealDeadline: 9n },
        10n,
        TX(2),
      ),
      // Another table.
      gameEventLog(
        "RoundRevealed",
        { tableId: 99n, round: 1, loser: ALICE, count: 3, quantity: 3, face: 5 },
        11n,
        TX(3),
      ),
      // Another contract (same event shape).
      foreign,
      // This step's own mover.
      gameEventLog(
        "RoundRevealed",
        { tableId: 13n, round: 1, loser: ALICE, count: 4, quantity: 3, face: 5 },
        13n,
        TX(5),
      ),
    ] as never);
    expect(pickMover(logs, { step: "reveal", tableId: 13n })).toEqual({ event: "RoundRevealed", txHash: TX(5) });
    // Not a reveal event for a deal; nothing of the deal's own after its start: no mover.
    expect(pickMover(logs, { step: "deal", tableId: 13n })).toBeNull();

    // Claim timeout: the LIAR! that came after the last bid, never an older reveal.
    const claim = decodeGameLogs([
      gameEventLog(
        "RoundRevealed",
        { tableId: 13n, round: 0, loser: ALICE, count: 1, quantity: 2, face: 6 },
        5n,
        TX(6),
      ),
      gameEventLog(
        "BidPlaced",
        { tableId: 13n, round: 1, bidder: ALICE, quantity: 3, face: 5, nextSeat: 1, deadline: 9n },
        20n,
        TX(7),
      ),
      gameEventLog(
        "LiarCalled",
        { tableId: 13n, round: 1, caller: BOB, bidder: ALICE, quantity: 3, face: 5, revealDeadline: 9n },
        21n,
        TX(8),
      ),
    ] as never);
    expect(pickMover(claim, { step: "claimTimeout", tableId: 13n })).toEqual({ event: "LiarCalled", txHash: TX(8) });
    expect(pickMover(claim, { step: "reveal", tableId: 13n })).toBeNull();

    // Deal: a startGame that dropped a non-payer emits PlayerDropped (no GameStarted).
    const deal = decodeGameLogs([
      gameEventLog("GameStarted", { tableId: 13n, round: 0, firstSeat: 0, deadline: 9n }, 3n, TX(9)),
      gameEventLog("PaidCheckRequested", { tableId: 13n, deadline: 9n }, 30n, TX(10)),
      gameEventLog("PlayerDropped", { tableId: 13n, player: BOB, seat: 1 }, 31n, TX(11)),
    ] as never);
    expect(pickMover(deal, { step: "deal", tableId: 13n })).toEqual({ event: "PlayerDropped", txHash: TX(11) });
    // Cancel reads all four (GameStarted, PlayerDropped, TableCancelled, RoundRevealed).
    expect(pickMover(deal, { step: "cancel", tableId: 13n })).toEqual({ event: "PlayerDropped", txHash: TX(11) });
  });

  it("E6-A5: PlayerDropped notice", async () => {
    const before = fake({
      step: "deal",
      phases: [Phase.AwaitingPaidProof, Phase.Joining],
      who: { event: "PlayerDropped", from: BOB },
    });
    expect(await runAdvance(before.deps)).toEqual({
      result: "alreadyDone",
      tone: "neutral",
      sent: false,
      message: `Seat 2 ${DROPPED}`,
    });
    expect(before.calls.send).toBe(0);

    const mined = fake({
      step: "deal",
      phases: [Phase.AwaitingPaidProof, Phase.AwaitingPaidProof, Phase.Joining],
      send: { ok: false, error: REVERTED, minedBlock: 130n },
      who: { event: "PlayerDropped", from: ALICE },
    });
    expect((await runAdvance(mined.deps)).message).toBe(`Seat 1 ${DROPPED}${SECOND}`);
  });

  it("E6-A5: no such event says moved the table on", async () => {
    const f = fake({
      step: "deal",
      phases: [Phase.AwaitingPaidProof, Phase.Joining],
      who: { event: null, from: null },
    });
    expect(await runAdvance(f.deps)).toEqual({
      result: "alreadyDone",
      tone: "neutral",
      sent: false,
      message: "Someone already moved the table on.",
    });
  });

  it("E6-A5: a failed read before sending shows the generic message", async () => {
    for (const step of ["deal", "reveal", "cancel", "claimTimeout"] as const) {
      const table = fake({
        step,
        phases: [],
        readTableAt: async () => {
          throw new Error("header not found after 3 retries");
        },
      });
      await expect(runAdvance(table.deps)).resolves.toEqual({
        result: "failed",
        tone: "error",
        sent: false,
        message: GENERIC,
      });
      expect(table.calls.send).toBe(0);

      const head = fake({
        step,
        phases: [Phase.Bidding],
        readHead: async () => {
          throw new Error("fetch failed");
        },
      });
      await expect(runAdvance(head.deps)).resolves.toEqual({
        result: "failed",
        tone: "error",
        sent: false,
        message: GENERIC,
      });
      expect(head.calls.send).toBe(0);
    }
  });

  it("E6-A5: a failed read after a mined revert is neutral", async () => {
    let reads = 0;
    const f = fake({
      step: "reveal",
      phases: [],
      readTableAt: async () => {
        reads++;
        if (reads > 2) throw new Error("header not found");
        return { phase: Phase.AwaitingReveal };
      },
      send: { ok: false, error: REVERTED, minedBlock: 130n },
    });
    await expect(runAdvance(f.deps)).resolves.toMatchObject({ tone: "neutral", sent: true, message: UNCHECKED });
    reads = 0;
    const out = await runAdvance(f.deps).catch(() => ({ result: "rejected" }));
    expect(out.result).not.toBe("failed");
    expect(out.result).not.toBe("done");
  });
});
