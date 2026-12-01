/**
 * E6-R6 adversarial tests and the owner's fixes a/b (2026-11-26). They sit ON TOP of the approved spec tests
 * (e6-r6.spec.test.ts), never in place of them.
 */
import type { Hex } from "viem";
import { describe, expect, it } from "vitest";

import { NO_SEAT, Phase } from "@/chain/reads";
import { initialTxState, txReducer, type TxState } from "@/chain/txQueue";
import {
  EMPTY_NOTE,
  NEUTRAL_NOTE_MS,
  noteOnPress,
  noteOnResult,
  panelNote,
  visibleNote,
  type AdvanceOutcome,
} from "@/lib/advance";
import { createDecryptCache } from "@/lib/decryptCache";
import { autoPush } from "@/lib/pusher";

const H = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const HASH = `0x${"ab".repeat(32)}` as Hex;

const base = {
  step: "deal" as const,
  phase: Phase.AwaitingPaidProof,
  mySeat: 1,
  botSeat: null,
  elapsedSeconds: 0,
  canWrite: true,
  autoTried: false,
  pushNow: false,
};

describe("E6-R6 adversarial", () => {
  it("R6-ADV-1: the automatic prompt comes once per step; only Push now repeats it", () => {
    expect(autoPush({ ...base, elapsedSeconds: 20 }).prompt).toBe(true);
    // Rejected in the wallet, or lost the race: no second automatic popup, ever, for this step.
    for (const elapsedSeconds of [20, 21, 60, 3_600]) {
      expect(autoPush({ ...base, elapsedSeconds, autoTried: true }).prompt).toBe(false);
    }
    expect(autoPush({ ...base, elapsedSeconds: 60, autoTried: true, pushNow: true }).prompt).toBe(true);
  });

  it("R6-ADV-2: odd clocks never prompt early and never hide the wait", () => {
    for (const elapsedSeconds of [-30, Number.NaN, 19]) {
      const out = autoPush({ ...base, elapsedSeconds });
      expect(out.prompt).toBe(false);
      expect(out.wait?.remainingSeconds).toBeGreaterThan(0);
    }
    // A spectator is not seat 1 ("You deal first." is never shown to a spectator).
    expect(autoPush({ ...base, mySeat: NO_SEAT }).wait?.text).not.toMatch(/^You /);
  });

  it("R6-ADV-3: the prefetched decrypt is reused only for exactly the same handle list", async () => {
    const cache = createDecryptCache();
    let calls = 0;
    const decrypt = async (handles: readonly Hex[]) => {
      calls++;
      return { abiEncoded: `0x0${handles.length}` as Hex, proof: `0x${"9".repeat(calls * 2)}` as Hex };
    };
    const first = await cache.get([H(1), H(2)], decrypt);
    // Same list (case does not matter): the very same bytes, no second KMS call.
    const upper = [H(1), H(2)].map((h) => h.toUpperCase().replace("0X", "0x") as Hex);
    expect(await cache.get(upper, decrypt)).toBe(first);
    expect(calls).toBe(1);
    // Another order or another list: a new decrypt, never the old bytes.
    const swapped = await cache.get([H(2), H(1)], decrypt);
    expect(calls).toBe(2);
    expect(swapped).not.toBe(first);
    await cache.get([H(1), H(2), H(3)], decrypt);
    expect(calls).toBe(3);
  });

  it("R6-ADV-4: a failed prefetch is not kept, so the push decrypts again", async () => {
    const cache = createDecryptCache();
    let calls = 0;
    const flaky = async () => {
      calls++;
      if (calls === 1) throw new Error("relayer 503");
      return { abiEncoded: "0x01" as Hex, proof: "0x02" as Hex };
    };
    await expect(cache.get([H(5)], flaky)).rejects.toThrow("relayer 503");
    expect(await cache.get([H(5)], flaky)).toEqual({ abiEncoded: "0x01", proof: "0x02" });
    expect(calls).toBe(2);
  });
});

describe("Owner fix a: a confirmed revert says what happened, in one red box", () => {
  it("FIX-A: after the check found the table unchanged, no 'may have moved on'; the panel adds no second box", () => {
    let s: TxState = txReducer(initialTxState, { type: "start", label: "Deal the dice", advancing: true, id: 3 });
    s = txReducer(txReducer(txReducer(s, { type: "simulated" }), { type: "estimated", gas: 1n }), {
      type: "submitted",
      hash: HASH,
    });
    s = txReducer(s, { type: "mined", blockNumber: 9n, success: false });
    const confirmed = txReducer(s, { type: "revertConfirmed", id: 3 });
    expect(confirmed.status).toBe("reverted");
    const message = confirmed.status === "reverted" ? confirmed.error.message : "";
    expect(message).not.toMatch(/may have moved on/i);
    expect(message).toMatch(/did not move/i);

    // The same outcome in the panel: shown by the transaction status only.
    const mined: AdvanceOutcome = { result: "failed", tone: "error", sent: true, message: "reverted" };
    expect(panelNote(mined)).toBeNull();
    const notSent: AdvanceOutcome = { result: "failed", tone: "error", sent: false, message: "x" };
    expect(panelNote(notSent)).toEqual({ message: "x", tone: "error" });
  });
});

describe("Owner fix b: notes do not outlive their moment", () => {
  const notYet: AdvanceOutcome = {
    result: "failed",
    tone: "neutral",
    sent: false,
    message: "Not yet: the chain has not reached the deadline.",
  };
  const error: AdvanceOutcome = { result: "failed", tone: "error", sent: false, message: "Something went wrong." };

  it("FIX-B1: a new press clears the old note; a press that did nothing keeps it", () => {
    let note = noteOnResult(EMPTY_NOTE, "k", error, 1_000);
    expect(visibleNote(note, "k", 2_000)).toBe(error);
    note = noteOnPress();
    expect(visibleNote(note, "k", 2_000)).toBeNull();
    const kept = noteOnResult(noteOnResult(EMPTY_NOTE, "k", error, 1_000), "k", null, 3_000);
    expect(visibleNote(kept, "k", 3_000)).toBe(error);
  });

  it("FIX-B2: 'Not yet' goes away by itself; any note goes away when the turn or deadline changes", () => {
    const note = noteOnResult(EMPTY_NOTE, "3:1:1000", notYet, 10_000);
    expect(visibleNote(note, "3:1:1000", 10_000 + NEUTRAL_NOTE_MS)).toBe(notYet);
    expect(visibleNote(note, "3:1:1000", 10_001 + NEUTRAL_NOTE_MS)).toBeNull();
    expect(visibleNote(note, "3:0:1300", 10_500)).toBeNull();
    // A red note stays until a press or a new turn, never on a timer.
    const red = noteOnResult(EMPTY_NOTE, "3:1:1000", error, 10_000);
    expect(visibleNote(red, "3:1:1000", 10_000 + 10 * NEUTRAL_NOTE_MS)).toBe(error);
    expect(visibleNote(red, "3:0:1300", 10_500)).toBeNull();
  });
});
