// @vitest-environment jsdom
/**
 * E6 addendum adversarial and invariant tests (spec-first VERIFY step). They sit ON TOP of the approved spec tests
 * (e6-addendum.spec.test.ts), never in place of them.
 */
import { act, createElement, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { Hex } from "viem";
import { describe, expect, it, vi } from "vitest";

import { getPinnedBlock, getSeenBlock, resetPinnedBlockForTests } from "@/chain/readPin";
import { getTableSeen } from "@/chain/reads";
import { TxQueueProvider, useTxQueue } from "@/chain/TxQueueProvider";
import { cancelWrite, claimTimeoutWrite } from "@/chain/writes";

import { NO_SEAT, Phase } from "@/chain/reads";
import { initialTxState, isBusy, txReducer, txStatusTone, type TxState } from "@/chain/txQueue";
import { AdvanceNote } from "@/components/AdvanceNote";
import { panelNote, runAdvance, STEP_PHASES, type AdvanceDeps, type AdvanceStep } from "@/lib/advance";
import { ALICE, BOB } from "@/lib/fixtures";
import { pushButtonDisabled, pushWait } from "@/lib/pusher";

/* eslint-disable @typescript-eslint/no-explicit-any */

// The provider's chain and wallet: a fake RPC and a fake wallet (no network). Every receipt is a mined revert.
const chain = vi.hoisted(() => ({
  publicClient: {
    getBlockNumber: async () => 125n,
    simulateContract: async () => ({}),
    estimateContractGas: async () => 100_000n,
    waitForTransactionReceipt: async ({ hash }: { hash: string }) => ({
      status: "reverted",
      blockNumber: 130n,
      transactionHash: hash,
    }),
  },
  walletClient: {
    account: { address: "0x1111111111111111111111111111111111111111" },
    chain: { id: 11155111 },
    writeContract: async () => `0x${"ef".repeat(32)}`,
  },
}));
vi.mock("wagmi", () => ({
  usePublicClient: () => chain.publicClient,
  useWalletClient: () => ({ data: chain.walletClient }),
}));

const H = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const ZERO_HANDLE = `0x${"0".repeat(64)}` as Hex;
const HASH = `0x${"cd".repeat(32)}` as Hex;
const REVERTED = {
  kind: "revertedOnchain",
  message: "The transaction was mined but reverted. The table may have moved on.",
};

function deps(over: Partial<AdvanceDeps> & { step: AdvanceStep; phases: number[] }) {
  const phases = [...over.phases];
  let last = phases[phases.length - 1] ?? Phase.None;
  const calls = { send: 0, decrypt: 0, who: 0 };
  const d: AdvanceDeps = {
    tableId: 13n,
    players: [ALICE, BOB],
    seenBlock: 0n,
    readHead: async () => 100n,
    readTableAt: async () => {
      if (phases.length > 0) last = phases.shift() as number;
      return { phase: last };
    },
    readHandlesAt: async () => [H(1), H(2)],
    publicDecrypt: async () => {
      calls.decrypt++;
      return { abiEncoded: "0x01" as Hex, proof: "0x02" as Hex };
    },
    simulateAt: async () => ({ ok: true }),
    send: async () => {
      calls.send++;
      return { ok: true };
    },
    whoMoved: async () => {
      calls.who++;
      return { event: "GameStarted", from: ALICE };
    },
    ...over,
  };
  return { d, calls };
}

describe("E6 addendum adversarial", () => {
  it("ADV-1: a zero handle stops before the KMS and the wallet", async () => {
    const { d, calls } = deps({
      step: "deal",
      phases: [Phase.AwaitingPaidProof],
      readHandlesAt: async () => [H(1), ZERO_HANDLE],
    });
    expect(await runAdvance(d)).toMatchObject({ result: "notReady", sent: false });
    expect(calls.decrypt).toBe(0);
    expect(calls.send).toBe(0);
  });

  it("ADV-2: a failing mover lookup still gives the neutral notice ('Someone')", async () => {
    const { d } = deps({
      step: "deal",
      phases: [Phase.Bidding],
      whoMoved: async () => {
        throw new Error("RPC down");
      },
    });
    expect(await runAdvance(d)).toEqual({
      result: "alreadyDone",
      tone: "neutral",
      sent: false,
      message: "Someone already dealt the dice.",
    });
  });

  it("ADV-3: a deal that lost to a cancel names the cancel, not a deal", async () => {
    const { d } = deps({
      step: "deal",
      phases: [Phase.AwaitingPaidProof, Phase.Cancelled],
      whoMoved: async () => ({ event: "TableCancelled", from: BOB.toUpperCase().replace("0X", "0x") }),
    });
    expect((await runAdvance(d)).message).toBe("Seat 2 already cancelled the table.");
  });

  it("ADV-4: the TxQueue lock refusing the write (error null) sends nothing and re-reads nothing", async () => {
    let reads = 0;
    const { d, calls } = deps({
      step: "cancel",
      phases: [Phase.AwaitingReveal],
      readTableAt: async () => {
        reads++;
        return { phase: Phase.AwaitingReveal };
      },
      send: async () => ({ ok: false, error: null }),
    });
    expect(await runAdvance(d)).toMatchObject({ result: "failed", sent: false, tone: "error" });
    expect(reads).toBe(1);
    expect(calls.who).toBe(0);
  });

  it("ADV-5: wallet rejection and soft 'not yet' are neutral, never red", async () => {
    const rejected = deps({
      step: "claimTimeout",
      phases: [Phase.Bidding],
      send: async () => ({
        ok: false,
        error: { kind: "rejected", message: "You cancelled in the wallet. Nothing was sent." },
      }),
    });
    expect(await runAdvance(rejected.d)).toMatchObject({ result: "failed", tone: "neutral", sent: false });

    const notYet = deps({
      step: "claimTimeout",
      phases: [Phase.Bidding],
      simulateAt: async () => ({
        ok: false,
        error: {
          kind: "contract",
          name: "DeadlineNotPassed",
          args: [13n, 1000n],
          silent: false,
          soft: true,
          message: "Not yet: the chain has not reached the deadline.",
        },
      }),
    });
    expect(await runAdvance(notYet.d)).toMatchObject({ result: "failed", tone: "neutral", sent: false });
    expect(notYet.calls.send).toBe(0);
  });

  it("ADV-6 (updated for E6-A5): a re-read failure after a mined revert is neutral, never red", async () => {
    let n = 0;
    const { d } = deps({
      step: "claimTimeout",
      phases: [Phase.Bidding],
      readTableAt: async () => {
        if (n++ > 0) throw new Error("RPC down");
        return { phase: Phase.Bidding };
      },
      send: async () => ({ ok: false, error: REVERTED, minedBlock: 130n }),
    });
    await expect(runAdvance(d)).resolves.toMatchObject({
      tone: "neutral",
      sent: true,
      message: "Could not check who moved the table; it may already be done.",
    });
  });

  it("ADV-7 (invariant): at most one send, and 'already' only when the table really moved", async () => {
    const steps: AdvanceStep[] = ["deal", "reveal", "cancel", "claimTimeout"];
    const allPhases = [1, 2, 3, 4, 5, 6];
    const simulations = [
      { ok: true as const },
      { ok: false as const, error: { kind: "contract", name: "WrongPhase", args: [], silent: true, message: "x" } },
      { ok: false as const, error: { kind: "unknown", message: "Something went wrong.", detail: "" } },
    ];
    const sends = [
      { ok: true as const },
      { ok: false as const, error: REVERTED, minedBlock: 120n },
      { ok: false as const, error: { kind: "rejected", message: "You cancelled in the wallet. Nothing was sent." } },
    ];
    let cases = 0;
    for (const step of steps) {
      for (const p1 of allPhases) {
        for (const p2 of allPhases) {
          for (const p3 of allPhases) {
            for (const sim of simulations) {
              for (const sendResult of sends) {
                const seen: number[] = [];
                const phases = [p1, p2, p3];
                const { d, calls } = deps({
                  step,
                  phases,
                  readTableAt: async () => {
                    const phase = phases.length > 0 ? (phases.shift() as number) : p3;
                    seen.push(phase);
                    return { phase };
                  },
                  simulateAt: async () => sim,
                  send: async () => {
                    calls.send++;
                    return sendResult;
                  },
                });
                const out = await runAdvance(d);
                cases++;
                expect(calls.send).toBeLessThanOrEqual(1);
                const movedSeen = seen.some((ph) => !STEP_PHASES[step].includes(ph));
                const saidMoved = !sim.ok && sim.error.kind === "contract";
                if (out.result === "alreadyDone") expect(movedSeen || saidMoved).toBe(true);
                if (out.result !== "alreadyDone") expect(out.message).not.toMatch(/already/i);
                // The first read already moved: nothing is ever sent.
                if (!STEP_PHASES[step].includes(p1)) expect(calls.send).toBe(0);
                // sent is true only when the wallet was used AND the transaction was mined.
                if (out.sent) expect(calls.send).toBe(1);
                if (out.sent) expect(sendResult.ok || sendResult.error === REVERTED).toBe(true);
                expect(out.tone === "ok").toBe(out.result === "done");
              }
            }
          }
        }
      }
    }
    expect(cases).toBe(4 * 6 * 6 * 6 * 3 * 3);
  });

  it("ADV-8: the queue cannot be dismissed or reused while checking; late settle events are ignored", () => {
    let s: TxState = txReducer(initialTxState, { type: "start", label: "Reveal the dice", advancing: true });
    s = txReducer(s, { type: "simulated" });
    s = txReducer(s, { type: "estimated", gas: 1n });
    s = txReducer(s, { type: "submitted", hash: HASH });
    s = txReducer(s, { type: "mined", blockNumber: 7n, success: false });
    expect(s.status).toBe("checking");
    expect(txReducer(s, { type: "reset" })).toBe(s);
    expect(txReducer(s, { type: "start", label: "Bid", advancing: false })).toBe(s);
    expect(txReducer(s, { type: "notice", label: "x", message: "y" })).toBe(s);
    // Settle events outside "checking" never invent a state.
    expect(txReducer(initialTxState, { type: "alreadyDone", message: "m" })).toBe(initialTxState);
    expect(txReducer(initialTxState, { type: "revertConfirmed" })).toBe(initialTxState);
    // A notice (nothing sent) is neutral and dismissable.
    const notice = txReducer(initialTxState, {
      type: "notice",
      label: "Deal the dice",
      message: "Seat 1 already dealt the dice.",
    });
    expect(notice).toMatchObject({ status: "alreadyDone" });
    expect(txStatusTone(notice)).toBe("neutral");
    expect(isBusy(notice)).toBe(false);
    expect(txReducer(notice, { type: "reset" })).toEqual(initialTxState);
    // A successful advancing write is a normal confirmation.
    let ok: TxState = txReducer(initialTxState, { type: "start", label: "Deal the dice", advancing: true });
    ok = txReducer(txReducer(txReducer(ok, { type: "simulated" }), { type: "estimated", gas: 1n }), {
      type: "submitted",
      hash: HASH,
    });
    expect(txReducer(ok, { type: "mined", blockNumber: 8n, success: true })).toMatchObject({ status: "confirmed" });
  });

  it("ADV-9: the wait never blocks Push now and never goes negative (offline first pusher)", () => {
    for (const elapsed of [-50, Number.NaN, 0, 1, 19, 20, 89, 90, 10_000]) {
      for (const mySeat of [0, 1, 2, 3, NO_SEAT]) {
        for (const botSeat of [null, 0, 2]) {
          const w = pushWait({ step: "reveal", mySeat, botSeat, elapsedSeconds: elapsed });
          expect(w.remainingSeconds).toBeGreaterThanOrEqual(0);
          expect(w.remainingSeconds).toBeLessThanOrEqual(w.waitSeconds);
          expect(Number.isFinite(w.remainingSeconds)).toBe(true);
          expect(w.text).not.toMatch(/NaN|-\d/);
          if (mySeat === NO_SEAT) expect(w.text).not.toMatch(/^You /);
          if (mySeat !== NO_SEAT && mySeat === (botSeat ?? 0)) expect(w.text).toBe("You reveal first.");
        }
      }
    }
    // Only a missing wallet or a busy write disable the button; the wait is not an input at all.
    expect(pushButtonDisabled({ canWrite: true, busy: false })).toBe(false);
    expect(pushButtonDisabled({ canWrite: false, busy: false })).toBe(true);
    expect(pushButtonDisabled({ canWrite: true, busy: true })).toBe(true);
  });

  it("ADV-10 (E6-A5 regression): the block of a mined revert counts as a block this tab has seen", async () => {
    const q = await mountQueue();
    resetPinnedBlockForTests();
    let out: any;
    await act(async () => {
      out = await q.current.run(cancelWrite(13n), { advancing: true });
    });
    expect(out).toMatchObject({ ok: false, minedBlock: 130n, error: { kind: "revertedOnchain" } });
    expect(getPinnedBlock()).toBe(130n);
    await act(async () => q.current.finishAdvance("Cancel the table", null, out.checkId));
  });

  it("ADV-11 (E6-A5 regression): a transaction ends only its own checking; nothing else runs meanwhile", async () => {
    const q = await mountQueue();
    let out: any;
    await act(async () => {
      out = await q.current.run(cancelWrite(13n), { advancing: true });
    });
    expect(q.current.state.status).toBe("checking");
    expect(typeof out.checkId).toBe("number");

    // runExclusive (the Play now batch) and any other write refuse while checking.
    let ran = false;
    await act(async () => {
      expect(
        await q.current.runExclusive("Play now", async () => {
          ran = true;
        }),
      ).toBeNull();
      expect(await q.current.run(claimTimeoutWrite(13n), { advancing: true })).toEqual({ ok: false, error: null });
    });
    expect(ran).toBe(false);

    // Another step's settle (no id, or a different id) leaves this checking alone.
    await act(async () => q.current.finishAdvance("Deal the dice", null));
    expect(q.current.state.status).toBe("checking");
    await act(async () => q.current.finishAdvance("Deal the dice", "Seat 2 already dealt the dice.", out.checkId + 1));
    expect(q.current.state.status).toBe("checking");

    // Its own settle ends it.
    await act(async () =>
      q.current.finishAdvance("Cancel the table", "Seat 1 already cancelled the table.", out.checkId),
    );
    expect(q.current.state).toMatchObject({ status: "alreadyDone", message: "Seat 1 already cancelled the table." });

    // Reducer level: a settle event with another id is ignored.
    let s: TxState = txReducer(initialTxState, { type: "start", label: "x", advancing: true, id: 7 });
    s = txReducer(txReducer(txReducer(s, { type: "simulated" }), { type: "estimated", gas: 1n }), {
      type: "submitted",
      hash: HASH,
    });
    s = txReducer(s, { type: "mined", blockNumber: 9n, success: false });
    expect(s).toMatchObject({ status: "checking", id: 7 });
    expect(txReducer(s, { type: "revertConfirmed", id: 8 })).toBe(s);
    expect(txReducer(s, { type: "alreadyDone", message: "m", id: 8 })).toBe(s);
    expect(txReducer(s, { type: "revertConfirmed", id: 7 })).toMatchObject({ status: "reverted" });
  });
});

describe("E6-A5 review MUST-FIX", () => {
  it("ADV-13: a push check never reads below the block the table view was read at (RPC lag)", async () => {
    resetPinnedBlockForTests();
    const heads = [150n, 140n];
    const readAt: bigint[] = [];
    const client = {
      getBlockNumber: async () => heads.shift() ?? 140n,
      readContract: async ({ blockNumber }: { blockNumber: bigint }) => {
        readAt.push(blockNumber);
        return { phase: Phase.AwaitingReveal };
      },
    } as unknown as Parameters<typeof getTableSeen>[0];

    // The page reads the table at 150 (the player sees AwaitingReveal) ...
    await getTableSeen(client, 13n);
    expect(getSeenBlock()).toBe(150n);
    // ... a later read on a lagging backend (head 140) still reads at 150, never below.
    await getTableSeen(client, 13n);
    expect(readAt).toEqual([150n, 150n]);

    // runAdvance gets that block as seenBlock: an older phase from a lagging node is never read.
    const tableAt: bigint[] = [];
    const { d, calls } = deps({
      step: "reveal",
      phases: [Phase.AwaitingReveal],
      seenBlock: getSeenBlock() ?? 0n,
      readHead: async () => 148n,
      readTableAt: async (block) => {
        tableAt.push(block);
        return { phase: block >= 150n ? Phase.AwaitingReveal : Phase.Bidding };
      },
    });
    expect(await runAdvance(d)).toMatchObject({ result: "done" });
    expect(tableAt.every((b) => b >= 150n)).toBe(true);
    expect(calls.send).toBe(1);
    resetPinnedBlockForTests();
  });
});

describe("E6 addendum NITs (owner 2026-11-26)", () => {
  it("ADV-12: every notice in one place; neutral words never in the success style", () => {
    const base = { sent: false, message: "m" } as const;
    // Shown by the transaction status, never by the panel too.
    for (const result of ["done", "alreadyDone", "unchecked"] as const) {
      expect(panelNote({ ...base, result, tone: result === "done" ? "ok" : "neutral" })).toBeNull();
    }
    expect(panelNote(null)).toBeNull();
    // The panel's own: neutral or error.
    expect(panelNote({ ...base, result: "notReady", tone: "neutral" })).toEqual({ message: "m", tone: "neutral" });
    expect(panelNote({ ...base, result: "failed", tone: "neutral" })).toEqual({ message: "m", tone: "neutral" });
    expect(panelNote({ ...base, result: "failed", tone: "error" })).toEqual({ message: "m", tone: "error" });

    const neutral = renderToStaticMarkup(
      createElement(AdvanceNote, { outcome: { ...base, result: "notReady", tone: "neutral" } }),
    );
    expect(neutral).toContain('role="status"');
    expect(neutral).not.toMatch(/class="[^"]*\bok\b/);
    const error = renderToStaticMarkup(
      createElement(AdvanceNote, { outcome: { ...base, result: "failed", tone: "error" } }),
    );
    expect(error).toContain('role="alert"');
    expect(
      renderToStaticMarkup(
        createElement(AdvanceNote, { outcome: { ...base, result: "alreadyDone", tone: "neutral" } }),
      ),
    ).toBe("");
  });
});

/** Renders the real TxQueueProvider (fake wagmi) and returns a live handle to its value. */
async function mountQueue() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const queueRef: { current: any } = { current: null };
  const capture = (value: unknown) => {
    queueRef.current = value;
  };
  function Probe({ onValue }: { onValue: (value: unknown) => void }) {
    const value = useTxQueue();
    useEffect(() => onValue(value));
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(createElement(TxQueueProvider, null, createElement(Probe, { onValue: capture })));
  });
  return queueRef;
}
