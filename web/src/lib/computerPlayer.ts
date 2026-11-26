import { checkBid, maxQuantity, smallestLegalBid } from "./bidRules";

/**
 * E6-R5: the practice round's computer player. Deterministic and simple on purpose (docs/SPEC.md E6-R5):
 *
 *   own(F)      = its own dice showing F
 *   unknown     = the other players' dice (playerCount × 5 − its own)
 *   expected(F) = own(F) + unknown / 6
 *
 * Facing a bid (Q, F) it calls LIAR! when Q > own(F) + unknown (impossible), when no legal raise exists, or when
 * Q > expected(F) + 1 (unlikely). Otherwise it bids the face it holds most (tie: the higher face) at the smallest
 * legal quantity; if that quantity is above expected + 1 it calls LIAR! instead (an opening bid is made anyway).
 *
 * It takes ONE argument with only its own dice, the current bid and the player count: it cannot see anyone else's
 * dice. Not for the Phase F bot as is: a deterministic "most-held face" bid publishes the cup. The bot builds on
 * this and adds the noise layer from docs/plans/phase-e.md "Bot strategy".
 */
export interface ComputerInput {
  readonly ownDice: readonly number[];
  /** null before the first bid. */
  readonly bid: { readonly quantity: number; readonly face: number } | null;
  readonly playerCount: number;
}

export type ComputerMove =
  | { readonly kind: "bid"; readonly quantity: number; readonly face: number }
  | { readonly kind: "liar" };

const LIAR: ComputerMove = { kind: "liar" };

export function computerMove(input: ComputerInput): ComputerMove {
  const { ownDice, bid, playerCount } = input;
  const unknown = maxQuantity(playerCount) - ownDice.length;
  const own = (face: number) => ownDice.filter((d) => d === face).length;
  const expected = (face: number) => own(face) + unknown / 6;
  const ctx = { playerCount, prevQuantity: bid?.quantity ?? 0, prevFace: bid?.face ?? 0 };

  if (bid) {
    if (bid.quantity > own(bid.face) + unknown) return LIAR;
    if (smallestLegalBid(ctx) === null) return LIAR;
    if (bid.quantity > expected(bid.face) + 1) return LIAR;
  }

  let face = 6;
  for (let f = 5; f >= 1; f--) if (own(f) > own(face)) face = f;

  let quantity: number | null = null;
  for (let q = Math.max(1, ctx.prevQuantity); q <= maxQuantity(playerCount); q++) {
    if (checkBid(ctx, q, face) === "ok") {
      quantity = q;
      break;
    }
  }
  if (quantity === null) {
    if (bid) return LIAR;
    // Unreachable for an opening (1 × any face is always legal); keep a legal answer anyway.
    const first = smallestLegalBid(ctx);
    return first ? { kind: "bid", ...first } : LIAR;
  }
  if (bid && quantity > expected(face) + 1) return LIAR;
  return { kind: "bid", quantity, face };
}
