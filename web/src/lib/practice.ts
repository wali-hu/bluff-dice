import { DICE_PER_PLAYER, FACES } from "@/config/game";

import { checkBid, type BidCheck } from "./bidRules";
import { computerMove, type ComputerInput, type ComputerMove } from "./computerPlayer";
import { revealSeats, verdict, type RevealView, type Verdict } from "./verdict";

/**
 * E6-R5: the wallet-free practice round on /how-to-play. One player against the computer, local dice from the
 * browser's `crypto.getRandomValues`, the game's own bid rule (lib/bidRules), the same verdict as the real reveal
 * (lib/verdict). Pure state transitions: no wallet, chain, relayer, network or storage, and the computer's decision
 * function only ever receives its own dice.
 */

export const PRACTICE_PLAYERS = 2;

export type Who = "you" | "computer";

export interface PracticeBid {
  readonly by: Who;
  readonly quantity: number;
  readonly face: number;
}

export interface PracticeState {
  readonly phase: "bidding" | "revealed";
  readonly player: readonly number[];
  readonly computer: readonly number[];
  readonly turn: Who;
  /** Oldest first. */
  readonly bids: readonly PracticeBid[];
  readonly caller?: Who;
  readonly verdict?: Verdict;
  readonly loser?: Who;
}

export interface Hands {
  readonly player: number[];
  readonly computer: number[];
}

/** A fair die from crypto.getRandomValues: bytes >= 252 are rejected so every face has the same chance. */
function rollDice(count: number): number[] {
  const out: number[] = [];
  const limit = 256 - (256 % FACES); // 252
  while (out.length < count) {
    const bytes = crypto.getRandomValues(new Uint8Array(count * 2));
    for (const b of bytes) {
      if (b < limit && out.length < count) out.push((b % FACES) + 1);
    }
  }
  return out;
}

export function dealPractice(): Hands {
  const dice = rollDice(DICE_PER_PLAYER * PRACTICE_PLAYERS);
  return { player: dice.slice(0, DICE_PER_PLAYER), computer: dice.slice(DICE_PER_PLAYER) };
}

export function startPractice({ deal = dealPractice, first = "you" }: { deal?: () => Hands; first?: Who } = {}) {
  const hands = deal();
  const state: PracticeState = {
    phase: "bidding",
    player: [...hands.player],
    computer: [...hands.computer],
    turn: first,
    bids: [],
  };
  return state;
}

function lastBid(state: PracticeState): PracticeBid | undefined {
  return state.bids[state.bids.length - 1];
}

function other(who: Who): Who {
  return who === "you" ? "computer" : "you";
}

function placeBid(state: PracticeState, by: Who, quantity: number, face: number): PracticeState {
  return { ...state, bids: [...state.bids, { by, quantity, face }], turn: other(by) };
}

function reveal(state: PracticeState, caller: Who): PracticeState {
  const bid = lastBid(state);
  if (!bid) return state;
  const v = verdict([...state.player, ...state.computer], bid.quantity, bid.face);
  return { ...state, phase: "revealed", caller, verdict: v, loser: v.bidTrue ? caller : bid.by };
}

export type PracticeResult =
  | { readonly ok: true; readonly state: PracticeState }
  | { readonly ok: false; readonly error: BidCheck | "NotYourTurn" | "NoBidToChallenge" };

/** The player's bid, checked with the game's bid rule (same error names as the contract). */
export function playerBid(state: PracticeState, quantity: number, face: number): PracticeResult {
  if (state.phase !== "bidding" || state.turn !== "you") return { ok: false, error: "NotYourTurn" };
  const prev = lastBid(state);
  const check = checkBid(
    { playerCount: PRACTICE_PLAYERS, prevQuantity: prev?.quantity ?? 0, prevFace: prev?.face ?? 0 },
    quantity,
    face,
  );
  if (check !== "ok") return { ok: false, error: check };
  return { ok: true, state: placeBid(state, "you", quantity, face) };
}

/** The player calls LIAR! on the computer's bid: every die is revealed. */
export function playerLiar(state: PracticeState): PracticeResult {
  if (state.phase !== "bidding" || state.turn !== "you") return { ok: false, error: "NotYourTurn" };
  if (!lastBid(state)) return { ok: false, error: "NoBidToChallenge" };
  return { ok: true, state: reveal(state, "you") };
}

/**
 * The computer's move. `decide` gets exactly { ownDice, bid, playerCount } (a copy of its own dice); an illegal
 * answer is never applied: it becomes LIAR! (or the smallest legal opening bid).
 */
export function computerTurn(
  state: PracticeState,
  decide: (input: ComputerInput) => ComputerMove = computerMove,
): PracticeState {
  if (state.phase !== "bidding" || state.turn !== "computer") return state;
  const prev = lastBid(state);
  const move = decide({
    ownDice: [...state.computer],
    bid: prev ? { quantity: prev.quantity, face: prev.face } : null,
    playerCount: PRACTICE_PLAYERS,
  });
  if (move.kind === "bid") {
    const ctx = { playerCount: PRACTICE_PLAYERS, prevQuantity: prev?.quantity ?? 0, prevFace: prev?.face ?? 0 };
    if (checkBid(ctx, move.quantity, move.face) === "ok") return placeBid(state, "computer", move.quantity, move.face);
  }
  if (prev) return reveal(state, "computer");
  return placeBid(state, "computer", 1, 1); // an illegal opening from `decide`: the smallest legal bid instead
}

/** The practice reveal in the same shape as the onchain one, so the same RevealBoard draws it. */
export function practiceRevealView(state: PracticeState): RevealView {
  const bid = lastBid(state);
  if (state.phase !== "revealed" || !bid || !state.verdict) return { kind: "none" };
  return {
    kind: "revealed",
    bid: { quantity: bid.quantity, face: bid.face },
    playerCount: PRACTICE_PLAYERS,
    seats: revealSeats([...state.player, ...state.computer], bid.face, [null, null], DICE_PER_PLAYER),
    count: state.verdict.count,
    bidTrue: state.verdict.bidTrue,
    loser: null,
    sentence: state.verdict.sentence,
  };
}
