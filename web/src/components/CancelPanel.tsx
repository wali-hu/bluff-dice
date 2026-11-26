"use client";

import { useState } from "react";

import { useTxQueue } from "@/chain/TxQueueProvider";
import { useAdvance } from "@/chain/useAdvance";
import type { AdvanceOutcome } from "@/lib/advance";
import { defaultDescribeContext, GENERIC_TX_MESSAGE } from "@/lib/errors";
import { cancelState } from "@/lib/tableRoom";
import { useNow } from "@/lib/useNow";

import { AdvanceNote } from "./AdvanceNote";
import { EncryptedAmountNote } from "./EncryptedAmountNote";
import styles from "./TableRoom.module.css";

/**
 * Stuck tables give the stakes back: after the proof deadline anyone may call `cancel`, and every seat gets its
 * own stake back. Shown to seated players and spectators alike.
 */
export function CancelPanel({
  tableId,
  phase,
  deadline,
  players,
}: {
  tableId: bigint;
  phase: number;
  deadline: bigint;
  /** Seat order, to name who cancelled first (E6-A2). */
  players: readonly string[];
}) {
  const tx = useTxQueue();
  const advance = useAdvance();
  const [failure, setFailure] = useState<AdvanceOutcome | null>(null);
  const now = BigInt(Math.floor(useNow() / 1000));
  const state = cancelState(phase, deadline, now);
  if (state.kind === "none") return null;
  if (state.kind === "wait") {
    return (
      <p className={styles.muted}>
        If this step is not sent onchain by {defaultDescribeContext.formatTime(state.deadline)}, anyone can cancel the
        table and every player gets their own stake back.
      </p>
    );
  }
  return (
    <div>
      <p className={styles.muted}>
        The deadline has passed. Anyone can now cancel this table: every player gets their own stake back.
      </p>
      <button
        type="button"
        className="button button-ghost"
        disabled={tx.busy}
        onClick={() =>
          void advance("cancel", tableId, players)
            .then((out) => {
              if (out !== null) setFailure(out);
            })
            .catch(() => setFailure({ result: "failed", tone: "error", sent: false, message: GENERIC_TX_MESSAGE }))
        }
      >
        Cancel table and refund every stake
      </button>
      <AdvanceNote outcome={failure} />
      <EncryptedAmountNote />
    </div>
  );
}
