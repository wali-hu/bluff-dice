import type { GameLog } from "@/chain/logs";
import { DICE_PER_PLAYER, FACES } from "@/config/game";
import { BLUFF_DICE_ADDRESS } from "@/contracts/addresses";

import { revealSeats, TIMEOUT_NO_REVEAL, verdict, type RevealView } from "./verdict";

export { verdict, TIMEOUT_NO_REVEAL, type RevealView, type Verdict } from "./verdict";

/**
 * E6-R1: the reveal of one round, from the table's BluffDice logs only. Pure.
 *
 * - Bid (Q, F), caller and bidder from this round's `LiarCalled`.
 * - Dice from the `PublicDecryptionVerified` log of the finalize transaction: the one in the SAME transaction as this
 *   round's `RoundRevealed`, emitted by BluffDice. Its cleartexts are one 32-byte word per die, seat order then die
 *   order (BluffDice._revealHandles). startGame's own PublicDecryptionVerified (paid flags) is a different
 *   transaction and is never read as dice.
 * - Nothing is face-up before `RoundRevealed`: that event means `FHE.checkSignatures` accepted the KMS proof.
 * - Count and loser are recomputed here and must match `RoundRevealed`; otherwise "mismatch", never a sentence.
 */
export function revealView(input: {
  readonly logs: readonly GameLog[];
  readonly tableId: bigint;
  readonly round: number;
  /** Seat order, exactly maxPlayers entries (the table is full once dice exist). */
  readonly players: readonly string[];
}): RevealView {
  const ours = input.logs.filter((log) => log.address.toLowerCase() === BLUFF_DICE_ADDRESS.toLowerCase());
  const ofRound = (log: GameLog) =>
    "tableId" in log.args &&
    (log.args as { tableId: bigint }).tableId === input.tableId &&
    "round" in log.args &&
    Number((log.args as { round: number | bigint }).round) === input.round;

  if (ours.some((log) => log.eventName === "TurnTimedOut" && ofRound(log))) {
    return { kind: "timeout", text: TIMEOUT_NO_REVEAL };
  }

  const liar = ours.find(
    (log): log is Extract<GameLog, { eventName: "LiarCalled" }> => log.eventName === "LiarCalled" && ofRound(log),
  );
  if (!liar) return { kind: "none" };
  const bid = { quantity: Number(liar.args.quantity), face: Number(liar.args.face) };
  const playerCount = input.players.length;

  const revealed = ours.find(
    (log): log is Extract<GameLog, { eventName: "RoundRevealed" }> => log.eventName === "RoundRevealed" && ofRound(log),
  );
  if (!revealed) return { kind: "pending", bid, playerCount };

  const proofLog = ours.find(
    (log): log is Extract<GameLog, { eventName: "PublicDecryptionVerified" }> =>
      log.eventName === "PublicDecryptionVerified" && log.transactionHash === revealed.transactionHash,
  );
  if (!proofLog) return { kind: "error", message: "The reveal transaction's dice could not be read." };

  const dice = decodeDice(proofLog.args.abiEncodedCleartexts, playerCount * DICE_PER_PLAYER);
  if (dice === null) return { kind: "error", message: "A revealed die was not between 1 and 6." };

  const seats = revealSeats(dice, bid.face, input.players, DICE_PER_PLAYER);
  const v = verdict(dice, bid.quantity, bid.face);
  const expectedLoser = v.bidTrue ? liar.args.caller : liar.args.bidder;
  const agrees =
    Number(revealed.args.count) === v.count &&
    Number(revealed.args.quantity) === bid.quantity &&
    Number(revealed.args.face) === bid.face &&
    revealed.args.loser.toLowerCase() === expectedLoser.toLowerCase();
  if (!agrees) {
    return {
      kind: "mismatch",
      text: `Mismatch: the dice show ${v.count}, the contract recorded ${Number(revealed.args.count)}. Check the transaction on Etherscan.`,
      bid,
      playerCount,
      seats,
    };
  }
  return {
    kind: "revealed",
    bid,
    playerCount,
    seats,
    count: v.count,
    bidTrue: v.bidTrue,
    loser: revealed.args.loser,
    sentence: v.sentence,
  };
}

/** One 32-byte word per die; null on a wrong length or any value outside 1..6. */
function decodeDice(cleartexts: string, expected: number): number[] | null {
  const hex = cleartexts.startsWith("0x") ? cleartexts.slice(2) : cleartexts;
  if (hex.length !== expected * 64) return null;
  const dice: number[] = [];
  for (let i = 0; i < expected; i++) {
    const value = BigInt(`0x${hex.slice(i * 64, (i + 1) * 64)}`);
    if (value < 1n || value > BigInt(FACES)) return null;
    dice.push(Number(value));
  }
  return dice;
}
