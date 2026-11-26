"use client";

import { useState } from "react";

import { useAdvance } from "@/chain/useAdvance";
import { useTxQueue } from "@/chain/TxQueueProvider";
import { isBotAddress } from "@/config/bot";
import { PROOF_TIMEOUT_SECONDS } from "@/config/game";
import { FheError } from "@/fhe/errors";
import { GENERIC_TX_MESSAGE } from "@/lib/errors";
import { advanceLock, type AdvanceOutcome } from "@/lib/advance";
import { pushButtonDisabled, pushWait } from "@/lib/pusher";
import { pushGasNote, type PushKind } from "@/lib/tableView";
import { useNow } from "@/lib/useNow";

import { AdvanceNote } from "./AdvanceNote";
import styles from "./GameTable.module.css";
import { RelayerStatus } from "./RelayerStatus";

const COPY: Record<PushKind, { title: string; button: string; what: string }> = {
  deal: {
    title: "Deal the dice",
    button: "Deal the dice",
    what: "The KMS decrypts every seat's paid flag; the contract checks the proof and, if every stake arrived, deals.",
  },
  reveal: {
    title: "Reveal the dice",
    button: "Reveal the dice",
    what: "The KMS decrypts every die; the contract checks the proof, counts the bid face and pays the winners.",
  },
};

/**
 * Deal / reveal push (E5-R16 + E6 addendum): runAdvance re-checks the table at the chain head right before the
 * wallet opens and turns a lost race into a neutral "Seat N already ...". The panel names who goes first (E6-A3);
 * the button is never blocked by that wait, so an offline first pusher can never freeze the table.
 */
export function PushPanel({
  tableId,
  kind,
  players,
  mySeat,
  deadline,
  canWrite,
}: {
  tableId: bigint;
  kind: PushKind;
  /** Seat order (maxPlayers entries). */
  players: readonly string[];
  mySeat: number;
  /** The phase's proof deadline (phase start + PROOF_TIMEOUT). */
  deadline: bigint;
  canWrite: boolean;
}) {
  const tx = useTxQueue();
  const advance = useAdvance();
  const now = useNow();
  const [outcome, setOutcome] = useState<AdvanceOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const copy = COPY[kind];

  const botIndex = players.findIndex((p) => isBotAddress(p));
  const startedAt = Number(deadline) - PROOF_TIMEOUT_SECONDS;
  const wait =
    now === 0
      ? null
      : pushWait({
          step: kind,
          mySeat,
          botSeat: botIndex === -1 ? null : botIndex,
          elapsedSeconds: Math.floor(now / 1000) - startedAt,
        });

  async function push() {
    // E6-A5: one press, one action. While a step runs in this tab, another press changes nothing.
    if (advanceLock.held) return;
    setBusy(true);
    try {
      const out = await advance(kind, tableId, players);
      if (out !== null) setOutcome(out);
    } catch (error) {
      setOutcome({
        result: "failed",
        tone: "error",
        sent: false,
        message: error instanceof FheError ? error.message : GENERIC_TX_MESSAGE,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.panel} aria-labelledby={`push-${kind}`}>
      <h2 id={`push-${kind}`} className={styles.sectionTitle}>
        {copy.title}
      </h2>
      <p className={styles.muted}>{copy.what}</p>
      {wait ? <p>{wait.text}</p> : null}
      <p className={styles.muted}>{pushGasNote(kind, players.length)}</p>
      <button
        type="button"
        className="button button-primary"
        disabled={busy || pushButtonDisabled({ canWrite, busy: tx.busy })}
        onClick={() => void push()}
      >
        {busy ? "Working…" : copy.button}
      </button>
      <RelayerStatus channel="publicDecrypt" hint="usually 4-10 s" onRetry={() => void push()} />
      <AdvanceNote outcome={outcome} />
    </section>
  );
}
