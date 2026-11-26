import { bidShort, faceWord } from "./words";

/**
 * E6-R1: the verdict of a LIAR! call and the shape the reveal board draws. Pure and import-free (beyond words),
 * shared by the onchain reveal (lib/reveal.ts) and the wallet-free practice round (lib/practice.ts).
 *
 * Same rule as BluffDice.finalizeReveal: count = dice equal to the bid face (ones are not wild); the bid is true
 * when count >= quantity; a true bid makes the caller lose, a false one the bidder.
 */

export interface Verdict {
  readonly count: number;
  readonly bidTrue: boolean;
  readonly sentence: string;
}

export function verdict(dice: readonly number[], quantity: number, face: number): Verdict {
  const count = dice.filter((d) => d === face).length;
  const bidTrue = count >= quantity;
  const sentence =
    `Bid: at least ${bidShort(quantity, face)}. The table had ${count} ${faceWord(face, count)}. ` +
    (bidTrue ? "The bid was TRUE: the caller loses." : "The bid was FALSE: the bidder loses.");
  return { count, bidTrue, sentence };
}

export interface RevealDie {
  readonly face: number;
  /** Equal to the bid face: highlighted. */
  readonly lit: boolean;
}

export interface RevealSeat {
  readonly seat: number;
  /** null in the practice round (no addresses there). */
  readonly address: string | null;
  readonly dice: readonly RevealDie[];
}

export interface RevealBid {
  readonly quantity: number;
  readonly face: number;
}

export type RevealView =
  /** No LIAR! (and no timeout) in this round. */
  | { readonly kind: "none" }
  /** LIAR! called, RoundRevealed not seen yet: nothing face-up. */
  | { readonly kind: "pending"; readonly bid: RevealBid; readonly playerCount: number }
  /** Settled by claimTurnTimeout: the dice are never revealed. */
  | { readonly kind: "timeout"; readonly text: string }
  /** The reveal log could not be read as dice (missing, wrong length, a value outside 1..6). */
  | { readonly kind: "error"; readonly message: string }
  /** Our recount disagrees with RoundRevealed: no verdict sentence. */
  | {
      readonly kind: "mismatch";
      readonly text: string;
      readonly bid: RevealBid;
      readonly playerCount: number;
      readonly seats: readonly RevealSeat[];
    }
  | {
      readonly kind: "revealed";
      readonly bid: RevealBid;
      readonly playerCount: number;
      readonly seats: readonly RevealSeat[];
      readonly count: number;
      readonly bidTrue: boolean;
      /** The loser's address (onchain), null in practice. */
      readonly loser: string | null;
      readonly sentence: string;
    };

export const TIMEOUT_NO_REVEAL = "No reveal: the turn timed out, so these dice stay encrypted forever.";

/** Seats in seat order, five dice each, the bid face lit. `dice` is flat: seat order, then die order. */
export function revealSeats(
  dice: readonly number[],
  face: number,
  addresses: readonly (string | null)[],
  perSeat = 5,
): RevealSeat[] {
  return addresses.map((address, seat) => ({
    seat,
    address,
    dice: dice.slice(seat * perSeat, seat * perSeat + perSeat).map((f) => ({ face: f, lit: f === face })),
  }));
}
