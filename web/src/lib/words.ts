import { DICE_PER_PLAYER } from "@/config/game";

/**
 * E6-R2/R3: bids and counts in plain words. Pure, no imports beyond the game constants, so the real table and the
 * wallet-free practice round print exactly the same sentences.
 */

const SINGULAR = ["one", "two", "three", "four", "five", "six"] as const;
const PLURAL = ["ones", "twos", "threes", "fours", "fives", "sixes"] as const;

/** "five" when exactly one die is meant, "fives" otherwise (0 fives, 2 fives). Faces outside 1..6 print as digits. */
export function faceWord(face: number, count: number): string {
  const words = count === 1 ? SINGULAR : PLURAL;
  return words[face - 1] ?? String(face);
}

/** "die" for exactly one, "dice" otherwise. */
export function diceWord(count: number): string {
  return count === 1 ? "die" : "dice";
}

/** Every die on the table: this table's player count × 5 (never the viewer's own five). */
export function totalDice(playerCount: number): number {
  return playerCount * DICE_PER_PLAYER;
}

/** E6-R2: "At least 3 dice showing five among all 10 dice." */
export function bidSentence({
  quantity,
  face,
  playerCount,
}: {
  readonly quantity: number;
  readonly face: number;
  readonly playerCount: number;
}): string {
  return `At least ${quantity} ${diceWord(quantity)} showing ${faceWord(face, 1)} among all ${totalDice(playerCount)} dice.`;
}

/** Short form for chips and headings: "3 × five". */
export function bidShort(quantity: number, face: number): string {
  return `${quantity} × ${faceWord(face, 1)}`;
}

export const UNLOCK_TO_COUNT = "Unlock to see how many you hold";

/**
 * E6-R3: the picker helper. `ownFaces` are the viewer's OWN decrypted dice (null while locked or decrypting);
 * nothing else is ever counted. Spectators get no "You hold" line at all.
 */
export function pickerHelper({
  playerCount,
  face,
  ownFaces,
  seated,
}: {
  readonly playerCount: number;
  readonly face: number;
  readonly ownFaces: readonly number[] | null;
  readonly seated: boolean;
}): { total: string; hold: string | null } {
  const total = `${totalDice(playerCount)} dice on the table.`;
  if (!seated) return { total, hold: null };
  if (ownFaces === null) return { total, hold: UNLOCK_TO_COUNT };
  const held = ownFaces.filter((f) => f === face).length;
  return { total, hold: `You hold ${held} ${faceWord(face, held)}.` };
}
