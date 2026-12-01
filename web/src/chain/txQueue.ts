import type { Hex } from "viem";

import type { TxError } from "@/lib/errors";

/**
 * One write at a time (global mutex). Sepolia lets an EIP-7702 delegated account (MetaMask smart account) have
 * only ONE pending transaction, and every game step depends on the previous receipt anyway.
 *
 * idle -> simulating -> estimating -> awaitingWallet -> pending -> confirmed | reverted
 * any step -> failed:  user rejected -> idle;  "in-flight transaction limit" -> blocked;  else -> reverted
 *
 * E6-A2: a write that moves the table to its next phase (deal, reveal, cancel, claim timeout) is started with
 * `advancing`. Its mined revert goes to "checking" (neutral, lock held) while the caller re-reads the table, then to
 * "alreadyDone" (someone else moved it: neutral) or "reverted" (revertConfirmed: a real error).
 */
type Advancing = { readonly advancing?: boolean; readonly id?: number };

export type TxState =
  | { readonly status: "idle" }
  | ({ readonly status: "simulating"; readonly label: string } & Advancing)
  | ({ readonly status: "estimating"; readonly label: string } & Advancing)
  | ({ readonly status: "awaitingWallet"; readonly label: string; readonly gas: bigint } & Advancing)
  | ({ readonly status: "pending"; readonly label: string; readonly hash: Hex } & Advancing)
  | { readonly status: "confirmed"; readonly label: string; readonly hash: Hex; readonly blockNumber: bigint }
  | {
      readonly status: "checking";
      readonly label: string;
      readonly hash: Hex;
      readonly blockNumber: bigint;
      /** E6-A5: the write this check belongs to; only its own settle event ends it. */
      readonly id?: number;
    }
  | { readonly status: "alreadyDone"; readonly label: string; readonly hash?: Hex; readonly message: string }
  | { readonly status: "reverted"; readonly label: string; readonly hash?: Hex; readonly error: TxError }
  | { readonly status: "blocked"; readonly label: string; readonly error: TxError };

const REVERTED_ONCHAIN: TxError = {
  kind: "revertedOnchain",
  message: "The transaction was mined but reverted. The table may have moved on.",
};

/** After "checking" found the table unchanged: the revert is real, and the table did NOT move (owner fix a). */
const REVERT_CONFIRMED: TxError = {
  kind: "revertedOnchain",
  message: "The transaction was mined but reverted, and the table did not move. Press again to retry.",
};

export type TxEvent =
  | { readonly type: "start"; readonly label: string; readonly advancing?: boolean; readonly id?: number }
  | { readonly type: "simulated" }
  | { readonly type: "estimated"; readonly gas: bigint }
  | { readonly type: "submitted"; readonly hash: Hex }
  | { readonly type: "mined"; readonly blockNumber: bigint; readonly success: boolean }
  | { readonly type: "failed"; readonly error: TxError }
  /**
   * Back-to-back writes (plain EOAs only): the previous write is pending and the next one goes to the wallet
   * without waiting for its receipt.
   */
  | { readonly type: "nextPrompt"; readonly label: string; readonly gas: bigint }
  /** E6-A2: after "checking", the table had moved: someone else did this step first. */
  | { readonly type: "alreadyDone"; readonly message: string; readonly id?: number }
  /** E6-A2: after "checking", the table had NOT moved: the revert is a real error. */
  | { readonly type: "revertConfirmed"; readonly id?: number }
  /** E6-A1: nothing was sent because someone else already did the step (neutral, when no write is in flight). */
  | { readonly type: "notice"; readonly label: string; readonly message: string }
  /** User dismissed a result, or confirmed they cleared the wallet's pending transaction. */
  | { readonly type: "reset" };

export const initialTxState: TxState = { status: "idle" };

/** States in which no other write may start (the mutex is held). */
export function isBusy(state: TxState): boolean {
  return (
    state.status === "simulating" ||
    state.status === "estimating" ||
    state.status === "awaitingWallet" ||
    state.status === "pending" ||
    state.status === "checking" ||
    state.status === "blocked"
  );
}

export type TxTone = "none" | "progress" | "ok" | "neutral" | "error";

/** How the transaction status is drawn: "neutral" is information (never the red alert box). */
export function txStatusTone(state: TxState): TxTone {
  switch (state.status) {
    case "idle":
      return "none";
    case "confirmed":
      return "ok";
    case "checking":
    case "alreadyDone":
      return "neutral";
    case "reverted":
    case "blocked":
      if (state.error.kind === "contract" && state.error.silent) return "none";
      if (state.error.kind === "contract" && state.error.soft) return "neutral";
      return "error";
    default:
      return "progress";
  }
}

/** Words for a disabled write button. */
export function busyReason(state: TxState): string | null {
  switch (state.status) {
    case "simulating":
    case "estimating":
      return `Preparing "${state.label}"…`;
    case "awaitingWallet":
      return `Confirm "${state.label}" in your wallet.`;
    case "pending":
      return `Waiting for "${state.label}" to be mined (usually about 12 s).`;
    case "checking":
      return "Mined but reverted. Checking whether someone else already did it…";
    case "blocked":
      return "Finish or cancel the pending transaction in your wallet first.";
    default:
      return null;
  }
}

export function txReducer(state: TxState, event: TxEvent): TxState {
  switch (event.type) {
    case "start":
      if (isBusy(state)) return state;
      return event.advancing
        ? {
            status: "simulating",
            label: event.label,
            advancing: true,
            ...(event.id === undefined ? {} : { id: event.id }),
          }
        : { status: "simulating", label: event.label };
    case "simulated":
      return state.status === "simulating" ? { ...state, status: "estimating" } : state;
    case "estimated":
      return state.status === "estimating" ? { ...state, status: "awaitingWallet", gas: event.gas } : state;
    case "nextPrompt":
      return state.status === "pending" ? { status: "awaitingWallet", label: event.label, gas: event.gas } : state;
    case "submitted":
      if (state.status !== "awaitingWallet") return state;
      return state.advancing
        ? {
            status: "pending",
            label: state.label,
            hash: event.hash,
            advancing: true,
            ...(state.id === undefined ? {} : { id: state.id }),
          }
        : { status: "pending", label: state.label, hash: event.hash };
    case "mined":
      if (state.status !== "pending") return state;
      if (event.success) {
        return { status: "confirmed", label: state.label, hash: state.hash, blockNumber: event.blockNumber };
      }
      return state.advancing
        ? {
            status: "checking",
            label: state.label,
            hash: state.hash,
            blockNumber: event.blockNumber,
            ...(state.id === undefined ? {} : { id: state.id }),
          }
        : { status: "reverted", label: state.label, hash: state.hash, error: REVERTED_ONCHAIN };
    case "alreadyDone":
      if (state.status !== "checking" || (event.id !== undefined && event.id !== state.id)) return state;
      return { status: "alreadyDone", label: state.label, hash: state.hash, message: event.message };
    case "notice":
      return isBusy(state) ? state : { status: "alreadyDone", label: event.label, message: event.message };
    case "revertConfirmed":
      if (state.status !== "checking" || (event.id !== undefined && event.id !== state.id)) return state;
      return { status: "reverted", label: state.label, hash: state.hash, error: REVERT_CONFIRMED };
    case "failed": {
      if (
        state.status !== "simulating" &&
        state.status !== "estimating" &&
        state.status !== "awaitingWallet" &&
        state.status !== "pending"
      ) {
        return state;
      }
      const { label } = state;
      const hash = state.status === "pending" ? state.hash : undefined;
      if (event.error.kind === "rejected") return { status: "idle" };
      if (event.error.kind === "inFlightLimit") return { status: "blocked", label, error: event.error };
      return { status: "reverted", label, hash, error: event.error };
    }
    case "reset":
      return state.status === "simulating" ||
        state.status === "estimating" ||
        state.status === "awaitingWallet" ||
        state.status === "pending" ||
        state.status === "checking"
        ? state
        : { status: "idle" };
  }
}

/**
 * Gas limit sent with every write: the node's estimate + 20%, rounded up. Never clamped to 2^24: since
 * Glamsterdam (EIP-8037) state gas is outside the per-tx execution cap and game txs can exceed 2^24 in total.
 */
export function gasWithMargin(estimate: bigint): bigint {
  if (estimate <= 0n) throw new Error("gas estimate must be positive");
  return (estimate * 12n + 9n) / 10n;
}

/** EIP-7702 delegation designator: 0xef0100 || 20-byte delegate address (23 bytes of code). */
export function isEip7702Delegated(code: Hex | undefined): boolean {
  return code !== undefined && /^0xef0100[0-9a-f]{40}$/i.test(code);
}

/**
 * Whether two writes may be sent back to back (the second before the first is mined). Only plain EOAs (no
 * code). Delegated EIP-7702 accounts are limited to one pending tx on Sepolia; other code is not a wallet we
 * support for that. Used later for the onboarding pipeline; the queue itself always runs one write at a time.
 */
export function allowsBackToBackWrites(code: Hex | undefined): boolean {
  return code === undefined || code === "0x";
}
