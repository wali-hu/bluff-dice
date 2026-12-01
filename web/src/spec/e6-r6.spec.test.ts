/**
 * E6-R6 spec tests (docs/SPEC.md "E6-R6: Automatic pusher election", approved 2026-11-24, amended by E6-A3).
 * These tests ARE the spec: never edit them to match the code; a wrong test is a spec change and needs the owner's
 * approval.
 *
 * Every test imports the module it needs itself, so a missing export fails only its own tests.
 */
import type { Hex } from "viem";
import { describe, expect, it } from "vitest";

import { NO_SEAT, Phase } from "@/chain/reads";
import { ALICE, BOB } from "@/lib/fixtures";

/* eslint-disable @typescript-eslint/no-explicit-any */

const H = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;

async function loadAutoPush() {
  const mod = (await import("@/lib/pusher")) as any;
  expect(typeof mod.autoPush, "autoPush").toBe("function");
  return mod.autoPush as (input: Record<string, unknown>) => any;
}

const base = {
  step: "deal",
  phase: Phase.AwaitingPaidProof,
  mySeat: 0,
  botSeat: null,
  elapsedSeconds: 0,
  canWrite: true,
  autoTried: false,
  pushNow: false,
};

describe("E6-R6: automatic pusher election", () => {
  it("E6-R6: wait per seat and for spectators", async () => {
    const autoPush = await loadAutoPush();
    // Seated humans: seat index × 20 s; the prompt comes exactly when the own wait ends, never before.
    for (const [mySeat, wait] of [
      [0, 0],
      [1, 20],
      [2, 40],
      [3, 60],
    ] as const) {
      const at = (elapsedSeconds: number) => autoPush({ ...base, mySeat, elapsedSeconds });
      expect(at(0).wait.waitSeconds).toBe(wait);
      if (wait > 0) expect(at(wait - 1).prompt).toBe(false);
      expect(at(wait).prompt).toBe(true);
    }
    // The bot is seated: every human waits 60 s.
    const withBot = (elapsedSeconds: number) => autoPush({ ...base, mySeat: 0, botSeat: 1, elapsedSeconds });
    expect(withBot(0).wait.waitSeconds).toBe(60);
    expect(withBot(59).prompt).toBe(false);
    expect(withBot(60).prompt).toBe(true);
    // Spectators: 90 s.
    const spectator = (elapsedSeconds: number) =>
      autoPush({ ...base, step: "reveal", phase: Phase.AwaitingReveal, mySeat: NO_SEAT, elapsedSeconds });
    expect(spectator(0).wait.waitSeconds).toBe(90);
    expect(spectator(89).prompt).toBe(false);
    expect(spectator(90).prompt).toBe(true);

    // Every viewer starts the (free) public decrypt at once; only the wallet prompt waits.
    for (const viewer of [
      { mySeat: 0 },
      { mySeat: 3 },
      { mySeat: NO_SEAT },
      { mySeat: 1, canWrite: false },
      { mySeat: 2, botSeat: 0 },
    ]) {
      expect(autoPush({ ...base, ...viewer, elapsedSeconds: 0 }).prefetch).toBe(true);
    }
  });

  it("E6-R6: push now skips the wait", async () => {
    const autoPush = await loadAutoPush();
    expect(autoPush({ ...base, mySeat: 3, elapsedSeconds: 0 }).prompt).toBe(false);
    expect(autoPush({ ...base, mySeat: 3, elapsedSeconds: 0, pushNow: true }).prompt).toBe(true);
    expect(autoPush({ ...base, mySeat: NO_SEAT, elapsedSeconds: 1, pushNow: true }).prompt).toBe(true);
    // Also after an automatic prompt was already tried (e.g. rejected in the wallet).
    expect(autoPush({ ...base, mySeat: 1, elapsedSeconds: 100, autoTried: true, pushNow: true }).prompt).toBe(true);
    // The button is never disabled by the wait.
    const { pushButtonDisabled } = (await import("@/lib/pusher")) as any;
    expect(pushButtonDisabled({ canWrite: true, busy: false })).toBe(false);
  });

  it("E6-R6: phase moved means no prompt", async () => {
    const autoPush = await loadAutoPush();
    // The table on screen already moved past the step: nothing to prefetch, no prompt, not even with Push now.
    for (const [step, phase] of [
      ["deal", Phase.Bidding],
      ["deal", Phase.Cancelled],
      ["reveal", Phase.Settled],
      ["reveal", Phase.Cancelled],
    ] as const) {
      for (const pushNow of [false, true]) {
        const out = autoPush({ ...base, step, phase, mySeat: 1, elapsedSeconds: 500, pushNow });
        expect(out.prompt).toBe(false);
        expect(out.prefetch).toBe(false);
      }
    }

    // Moved between the wait and the prompt: the re-read at the head stops it, a neutral success, no wallet.
    const { runAdvance } = (await import("@/lib/advance")) as any;
    const phases = [Phase.AwaitingPaidProof, Phase.Bidding];
    let sends = 0;
    const out = await runAdvance({
      step: "deal",
      tableId: 13n,
      players: [ALICE, BOB],
      seenBlock: 0n,
      readHead: async () => 100n,
      readTableAt: async () => ({ phase: phases.shift() ?? Phase.Bidding }),
      readHandlesAt: async () => [H(1), H(2)],
      publicDecrypt: async () => ({ abiEncoded: "0x01" as Hex, proof: "0x02" as Hex }),
      simulateAt: async () => ({ ok: true }),
      send: async () => {
        sends++;
        return { ok: true };
      },
      whoMoved: async () => ({ event: "GameStarted", from: ALICE }),
    });
    expect(sends).toBe(0);
    expect(out).toMatchObject({ result: "alreadyDone", tone: "neutral", sent: false });
  });

  it("E6-R6: disconnected viewer is never prompted", async () => {
    const autoPush = await loadAutoPush();
    for (const mySeat of [0, 1, NO_SEAT]) {
      for (const elapsedSeconds of [0, 20, 90, 10_000]) {
        for (const pushNow of [false, true]) {
          expect(autoPush({ ...base, mySeat, elapsedSeconds, pushNow, canWrite: false }).prompt).toBe(false);
        }
      }
    }
  });
});
