import type { Hex } from "viem";

import type { GameLog } from "@/chain/logs";
import { Phase } from "@/chain/reads";
import { BLUFF_DICE_ADDRESS } from "@/contracts/addresses";
import { cancelWrite, claimTimeoutWrite, finalizeRevealWrite, startGameWrite } from "@/chain/writes";

import { GENERIC_TX_MESSAGE, type TxError } from "./errors";
import { hasZeroHandle } from "./tableView";

/**
 * E6 addendum A1/A2: one path for every transaction that moves a table to its next phase and that anyone may send
 * (deal = startGame, reveal = finalizeReveal, cancel, claim timeout = claimTurnTimeout). Every side effect is
 * injected, so the whole flow is tested without a chain, a KMS or a wallet.
 *
 *   1. block = max(fresh head, highest block this tab has seen); read the table AT that block; moved -> stop.
 *   2. deal / reveal: read the handle list from the contract view at that block, public-decrypt exactly that list,
 *      then read a fresh head again and re-check the table there (the KMS takes seconds).
 *   3. simulate the exact call at that block; WrongPhase / NotCancellable -> stop ("already done").
 *   4. send (only now does the wallet open).
 *   5. mined but reverted -> re-read the table at a block >= the revert; moved -> "already done" (neutral, with
 *      who did it), unchanged -> a real error.
 *
 * E6-A5: a read that fails before sending is the E5-R11 generic error (never silent); after a mined revert it is
 * the neutral "Could not check ...". One step at a time per tab: `advanceLock`.
 *
 * Not covered by any check: the seconds while the wallet popup is open and the transaction waits to be mined, and
 * another browser's pending transaction (invisible to us). Step 5 handles a race that still happens.
 */
export type AdvanceStep = "deal" | "reveal" | "cancel" | "claimTimeout";

export type AdvanceWrite =
  | ReturnType<typeof startGameWrite>
  | ReturnType<typeof finalizeRevealWrite>
  | ReturnType<typeof cancelWrite>
  | ReturnType<typeof claimTimeoutWrite>;

export interface AdvanceDeps {
  readonly step: AdvanceStep;
  readonly tableId: bigint;
  /** Seat order; used only to name who moved the table first. */
  readonly players: readonly string[];
  /** The highest block this tab has seen (our last receipt); no check ever reads below it. */
  readonly seenBlock: bigint;
  readonly readHead: () => Promise<bigint>;
  readonly readTableAt: (block: bigint) => Promise<{ readonly phase: number }>;
  readonly readHandlesAt?: (block: bigint) => Promise<readonly Hex[]>;
  readonly publicDecrypt?: (handles: readonly Hex[]) => Promise<{ abiEncoded: Hex; proof: Hex }>;
  readonly simulateAt: (
    write: AdvanceWrite,
    block: bigint,
  ) => Promise<{ readonly ok: true } | { readonly ok: false; readonly error: unknown }>;
  readonly send: (
    write: AdvanceWrite,
  ) => Promise<{ readonly ok: true } | { readonly ok: false; readonly error: unknown; readonly minedBlock?: bigint }>;
  /**
   * The event that moved the table on (only this step's own events, E6-A5) and the sender of its transaction.
   * `{ event: null, from: null }`: looked, no such event. `null` (or a throw): the lookup itself failed.
   */
  readonly whoMoved: () => Promise<{ readonly event: string | null; readonly from: string | null } | null>;
}

export interface AdvanceOutcome {
  /** "unchecked": ours was mined but reverted and the table could not be re-read (E6-A5). */
  readonly result: "done" | "alreadyDone" | "unchecked" | "notReady" | "failed";
  /** "neutral" is information, never the red error style. */
  readonly tone: "ok" | "neutral" | "error";
  /** A transaction was sent (and mined). */
  readonly sent: boolean;
  readonly message: string;
}

/** Phases in which the step is still to be done (BluffDice `_tableInPhase` / `cancel` checks). */
export const STEP_PHASES: Record<AdvanceStep, readonly number[]> = {
  deal: [Phase.AwaitingPaidProof],
  reveal: [Phase.AwaitingReveal],
  cancel: [Phase.AwaitingPaidProof, Phase.AwaitingReveal],
  claimTimeout: [Phase.Bidding],
};

/** Contract errors that mean "the table already moved past this step". */
const ALREADY_MOVED_ERRORS = new Set(["WrongPhase", "NotCancellable"]);

const VERBS: Record<string, string> = {
  GameStarted: "dealt the dice",
  RoundRevealed: "revealed the dice",
  TableCancelled: "cancelled the table",
  TurnTimedOut: "claimed the timeout",
  LiarCalled: "called LIAR!",
  PlayerDropped:
    "tried to deal: anyone who had not paid was dropped, so no dice were dealt and the table is open again.",
};

/** E6-A5: no matching event was found. */
const MOVED_ON = "moved the table on";

/** E6-A5: the events that can move the table past each step (the notice reads only these). */
export const STEP_MOVERS: Record<AdvanceStep, readonly string[]> = {
  deal: ["GameStarted", "PlayerDropped", "TableCancelled"],
  reveal: ["RoundRevealed", "TableCancelled"],
  cancel: ["GameStarted", "PlayerDropped", "TableCancelled", "RoundRevealed"],
  claimTimeout: ["TurnTimedOut", "LiarCalled"],
};

/** The events that START each step: movers count only after the newest of these. */
const STEP_STARTS: Record<AdvanceStep, readonly string[]> = {
  deal: ["PaidCheckRequested"],
  reveal: ["LiarCalled"],
  cancel: ["PaidCheckRequested", "LiarCalled"],
  claimTimeout: ["GameStarted", "BidPlaced"],
};

/** When the lookup itself failed (sender unknown): the step's own outcome (A2). */
const STEP_VERBS: Record<AdvanceStep, string> = {
  deal: "dealt the dice",
  reveal: "revealed the dice",
  cancel: "cancelled the table",
  claimTimeout: "claimed the timeout",
};

export const ARRIVED_SECOND = "Your transaction arrived second and reverted. It cost a little gas; no chips were lost.";
export const UNCHECKED = "Could not check who moved the table; it may already be done.";
const DONE = "Done: the table moved on.";
const NOT_READY = "Some values are not set yet. Wait a few seconds and press again.";
const GENERIC = "The transaction did not go through. Press again.";

/** A read that failed before anything was sent (E6-A5): never silent, the E5-R11 generic words. */
class ReadFailed extends Error {}

async function read<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new ReadFailed(error instanceof Error ? error.message : String(error));
  }
}

/** "Seat 2" | "A spectator" | "Someone": the sender of the transaction that moved the table. */
export function moverLabel(from: string | null | undefined, players: readonly string[]): string {
  if (!from) return "Someone";
  const seat = players.findIndex((p) => p.toLowerCase() === from.toLowerCase());
  return seat === -1 ? "A spectator" : `Seat ${seat + 1}`;
}

/** E6-A2 wording: "Seat 1 already dealt the dice." (+ the "arrived second" sentence when ours was mined). */
export function alreadyDoneText(
  step: AdvanceStep,
  mover: { event: string | null; from: string | null } | null,
  players: readonly string[],
  sent: boolean,
) {
  const verb = mover === null ? STEP_VERBS[step] : ((mover.event && VERBS[mover.event]) ?? MOVED_ON);
  const head = `${moverLabel(mover?.from, players)} already ${verb}`;
  const sentence = /[.!?]$/.test(head) ? head : `${head}.`;
  return sent ? `${sentence} ${ARRIVED_SECOND}` : sentence;
}

function errorOf(error: unknown): TxError | null {
  return error && typeof error === "object" && "kind" in error ? (error as TxError) : null;
}

function alreadyMoved(error: unknown): boolean {
  const e = errorOf(error);
  return e?.kind === "contract" && ALREADY_MOVED_ERRORS.has(e.name);
}

function messageOf(error: unknown): string {
  return errorOf(error)?.message ?? GENERIC;
}

/** E5-R7: an expected "not yet" (soft contract error, e.g. DeadlineNotPassed) is information, not a failure. */
function toneOf(error: unknown): AdvanceOutcome["tone"] {
  const e = errorOf(error);
  return e?.kind === "contract" && e.soft ? "neutral" : "error";
}

const max = (a: bigint, b: bigint) => (a > b ? a : b);

/**
 * E6-A5: the newest of this step's own moving events for this table, after the newest event that started the step
 * (e.g. the reveal's LiarCalled), from BluffDice only. `logs` in chain order. Pure.
 */
export function pickMover(
  logs: readonly GameLog[],
  { step, tableId }: { readonly step: AdvanceStep; readonly tableId: bigint },
): { event: string; txHash: Hex } | null {
  const ours = logs.filter(
    (log) =>
      log.address.toLowerCase() === BLUFF_DICE_ADDRESS.toLowerCase() &&
      "tableId" in log.args &&
      (log.args as { tableId: bigint }).tableId === tableId,
  );
  let start = -1;
  ours.forEach((log, i) => {
    if (STEP_STARTS[step].includes(log.eventName)) start = i;
  });
  for (let i = ours.length - 1; i > start; i--) {
    const log = ours[i];
    if (log && STEP_MOVERS[step].includes(log.eventName)) return { event: log.eventName, txHash: log.transactionHash };
  }
  return null;
}

/** E6-A5: one press, one action. While a step runs in this tab, every other press does nothing (null). */
export function createAdvanceLock() {
  let held = false;
  return {
    get held() {
      return held;
    },
    async run<T>(work: () => Promise<T>): Promise<T | null> {
      if (held) return null;
      held = true;
      try {
        return await work();
      } finally {
        held = false;
      }
    },
  };
}

/** The one lock for this tab (deal, reveal, cancel and claim timeout all share it). */
export const advanceLock = createAdvanceLock();

export async function runAdvance(deps: AdvanceDeps): Promise<AdvanceOutcome> {
  try {
    return await advance(deps);
  } catch (error) {
    if (error instanceof ReadFailed)
      return { result: "failed", tone: "error", sent: false, message: GENERIC_TX_MESSAGE };
    throw error;
  }
}

async function advance(deps: AdvanceDeps): Promise<AdvanceOutcome> {
  const expected = STEP_PHASES[deps.step];
  const moved = (phase: number) => !expected.includes(phase);
  const already = async (sent: boolean): Promise<AdvanceOutcome> => ({
    result: "alreadyDone",
    tone: "neutral",
    sent,
    message: alreadyDoneText(deps.step, await deps.whoMoved().catch(() => null), deps.players, sent),
  });
  const failed = (sent: boolean, message: string, tone: AdvanceOutcome["tone"] = "error"): AdvanceOutcome => ({
    result: "failed",
    tone,
    sent,
    message,
  });

  // 1. The table at the head (never below a block this tab has seen).
  let block = max(await read(deps.readHead), deps.seenBlock);
  if (moved((await read(() => deps.readTableAt(block))).phase)) return already(false);

  // 2. Deal / reveal: decrypt the contract's own handle list, then re-check at a fresh head.
  let write: AdvanceWrite;
  if (deps.step === "deal" || deps.step === "reveal") {
    if (!deps.readHandlesAt || !deps.publicDecrypt)
      throw new Error("deal and reveal need readHandlesAt and publicDecrypt");
    const readHandlesAt = deps.readHandlesAt;
    const handles = await read(() => readHandlesAt(block));
    if (handles.length === 0 || hasZeroHandle(handles)) {
      return { result: "notReady", tone: "neutral", sent: false, message: NOT_READY };
    }
    const { abiEncoded, proof } = await deps.publicDecrypt(handles);
    block = max(await read(deps.readHead), block);
    if (moved((await read(() => deps.readTableAt(block))).phase)) return already(false);
    write =
      deps.step === "deal"
        ? startGameWrite(deps.tableId, abiEncoded, proof)
        : finalizeRevealWrite(deps.tableId, abiEncoded, proof);
  } else {
    write = deps.step === "cancel" ? cancelWrite(deps.tableId) : claimTimeoutWrite(deps.tableId);
  }

  // 3. The exact call at that block: no wallet prompt unless it would succeed there.
  const simulated = await deps.simulateAt(write, block);
  if (!simulated.ok) {
    if (alreadyMoved(simulated.error)) return already(false);
    return failed(false, messageOf(simulated.error), toneOf(simulated.error));
  }

  // 4. Only now the wallet opens.
  const sent = await deps.send(write);
  if (sent.ok) return { result: "done", tone: "ok", sent: true, message: DONE };

  const error = errorOf(sent.error);
  if (error?.kind === "revertedOnchain") {
    // 5. Mined but reverted: did someone else move the table first? A failed read here is neutral (E6-A5).
    let phase: number;
    try {
      const after = max(await deps.readHead(), sent.minedBlock ?? block);
      phase = (await deps.readTableAt(after)).phase;
    } catch {
      return { result: "unchecked", tone: "neutral", sent: true, message: UNCHECKED };
    }
    if (moved(phase)) return already(true);
    return failed(true, error.message);
  }
  // Nothing was mined: the TxQueue's own simulation refused, or the wallet did.
  if (alreadyMoved(error)) return already(false);
  if (error?.kind === "rejected") return failed(false, error.message, "neutral");
  return failed(false, messageOf(error), toneOf(error));
}

/**
 * Where an outcome is shown (owner NIT 2026-11-26: every notice in ONE place). "done", "alreadyDone" and
 * "unchecked" live in the transaction status (TxStatus); a panel shows only what stays its own: a failure or
 * "not ready". Neutral words never use the success style.
 */
export function panelNote(out: AdvanceOutcome | null): { message: string; tone: "neutral" | "error" } | null {
  if (!out || out.result === "done" || out.result === "alreadyDone" || out.result === "unchecked") return null;
  // A mined revert that is a real error is the transaction status's one red box, never a second one here.
  if (out.sent) return null;
  return { message: out.message, tone: out.tone === "error" ? "error" : "neutral" };
}

/**
 * A panel's note over time (owner 2026-11-26): a new press clears the old note; a note belongs to the table state it
 * was made for (`key`, e.g. phase + deadline) and disappears when that changes; a neutral note (e.g. "Not yet")
 * also disappears after NEUTRAL_NOTE_MS. Pure.
 */
export interface NoteState {
  readonly key: string;
  readonly outcome: AdvanceOutcome | null;
  readonly atMs: number;
}

export const EMPTY_NOTE: NoteState = { key: "", outcome: null, atMs: 0 };
export const NEUTRAL_NOTE_MS = 15_000;

export function noteOnPress(): NoteState {
  return EMPTY_NOTE;
}

/** `outcome` null = the press did nothing (the tab was busy): the note stays as it was. */
export function noteOnResult(state: NoteState, key: string, outcome: AdvanceOutcome | null, nowMs: number): NoteState {
  return outcome === null ? state : { key, outcome, atMs: nowMs };
}

export function visibleNote(state: NoteState, key: string, nowMs: number): AdvanceOutcome | null {
  if (!state.outcome || state.key !== key) return null;
  if (state.outcome.tone !== "error" && nowMs - state.atMs > NEUTRAL_NOTE_MS) return null;
  return state.outcome;
}
