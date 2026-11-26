"use client";

import { useTxQueue } from "@/chain/TxQueueProvider";
import { bidWrite } from "@/chain/writes";
import type { BidContext } from "@/lib/bidRules";

import { BidChooser } from "./BidChooser";

/** The real table's picker: a chosen bid is sent as `bid(tableId, quantity, face)` through the TxQueue. */
export function BidPicker({
  tableId,
  ctx,
  ownFaces,
}: {
  tableId: bigint;
  ctx: BidContext;
  /** The viewer's own decrypted dice, null while locked or decrypting (E6-R3). */
  ownFaces: readonly number[] | null;
}) {
  const tx = useTxQueue();
  return (
    <BidChooser
      key={`${ctx.prevQuantity}:${ctx.prevFace}`}
      ctx={ctx}
      busy={tx.busy}
      ownFaces={ownFaces}
      seated
      onBid={(quantity, face) => void tx.run(bidWrite(tableId, quantity, face))}
    />
  );
}
