"use client";

import { useEffect, useState } from "react";

import { useTxQueue } from "@/chain/TxQueueProvider";
import { useAdvance, usePrefetchDecrypt } from "@/chain/useAdvance";
import { isBotAddress } from "@/config/bot";
import { PROOF_TIMEOUT_SECONDS } from "@/config/game";
import { FheError } from "@/fhe/errors";
import { advanceLock, EMPTY_NOTE, noteOnPress, noteOnResult, visibleNote, type NoteState } from "@/lib/advance";
import { GENERIC_TX_MESSAGE } from "@/lib/errors";
import { autoPush, pushButtonDisabled } from "@/lib/pusher";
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
 * Deal / reveal push (E5-R16, E6-R6, E6 addendum). Every viewer prefetches the free public decrypt at once; the
 * wallet prompt is staggered (seat index × 20 s, 60 s with the bot, spectators 90 s) and comes automatically once
 * per step; "Push now" skips the wait and is never blocked by it, so an offline first pusher can never freeze the
 * table. runAdvance re-checks the table at the chain head right before the wallet opens and turns a lost race into a
 * neutral "Seat N already ...".
 */
export function PushPanel({
  tableId,
  kind,
  phase,
  players,
  mySeat,
  deadline,
  canWrite,
}: {
  tableId: bigint;
  kind: PushKind;
  /** The table's phase as on screen. */
  phase: number;
  /** Seat order (maxPlayers entries). */
  players: readonly string[];
  mySeat: number;
  /** The phase's proof deadline (phase start + PROOF_TIMEOUT). */
  deadline: bigint;
  canWrite: boolean;
}) {
  const tx = useTxQueue();
  const advance = useAdvance();
  const prefetch = usePrefetchDecrypt();
  const now = useNow();
  const [note, setNote] = useState<NoteState>(EMPTY_NOTE);
  const [busy, setBusy] = useState(false);
  const [autoTriedFor, setAutoTriedFor] = useState<string | null>(null);
  const [prefetchedFor, setPrefetchedFor] = useState<string | null>(null);
  const copy = COPY[kind];
  // One step = this table, this push, this phase start (its deadline).
  const key = `${tableId}:${kind}:${deadline}`;

  const botIndex = players.findIndex((p) => isBotAddress(p));
  const startedAt = Number(deadline) - PROOF_TIMEOUT_SECONDS;
  const plan = (pushNow: boolean) =>
    autoPush({
      step: kind,
      phase,
      mySeat,
      botSeat: botIndex === -1 ? null : botIndex,
      elapsedSeconds: Math.floor(now / 1000) - startedAt,
      canWrite,
      autoTried: autoTriedFor === key,
      pushNow,
    });
  const auto = now === 0 ? null : plan(false);

  async function push() {
    // E6-A5: one press, one action. While a step runs in this tab, another press changes nothing.
    if (advanceLock.held) return;
    setNote(noteOnPress());
    setBusy(true);
    try {
      const out = await advance(kind, tableId, players);
      setNote((s) => noteOnResult(s, key, out, Date.now()));
    } catch (error) {
      const message = error instanceof FheError ? error.message : GENERIC_TX_MESSAGE;
      setNote((s) => noteOnResult(s, key, { result: "failed", tone: "error", sent: false, message }, Date.now()));
    } finally {
      setBusy(false);
    }
  }

  // E6-R6: the free decrypt starts as soon as the step exists (all viewers, no wallet needed).
  const shouldPrefetch = Boolean(auto?.prefetch) && prefetchedFor !== key;
  useEffect(() => {
    if (!shouldPrefetch) return;
    const timer = setTimeout(() => {
      setPrefetchedFor(key);
      void prefetch(kind, tableId).catch(() => undefined); // the push decrypts again if this failed
    }, 0);
    return () => clearTimeout(timer);
  }, [shouldPrefetch, key, kind, tableId, prefetch]);

  // E6-R6: the automatic prompt, once per step, when this viewer's own wait is over.
  const shouldPrompt = Boolean(auto?.prompt) && !busy && !tx.busy;
  useEffect(() => {
    if (!shouldPrompt) return;
    const timer = setTimeout(() => {
      setAutoTriedFor(key);
      void push();
    }, 0);
    return () => clearTimeout(timer);
    // push is recreated every render; the prompt is keyed by `key` and fires once (autoTriedFor).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldPrompt, key]);

  return (
    <section className={styles.panel} aria-labelledby={`push-${kind}`}>
      <h2 id={`push-${kind}`} className={styles.sectionTitle}>
        {copy.title}
      </h2>
      <p className={styles.muted}>{copy.what}</p>
      {auto?.wait ? <p>{auto.wait.text}</p> : null}
      <p className={styles.muted}>{pushGasNote(kind, players.length)}</p>
      {canWrite ? null : <p className={styles.muted}>Connect a wallet on Sepolia to push this step yourself.</p>}
      <button
        type="button"
        className="button button-primary"
        disabled={busy || pushButtonDisabled({ canWrite, busy: tx.busy })}
        onClick={() => {
          if (plan(true).prompt) void push();
        }}
      >
        {busy ? "Working…" : auto?.wait && auto.wait.remainingSeconds > 0 ? "Push now" : copy.button}
      </button>
      <RelayerStatus channel="publicDecrypt" hint="usually 4-10 s" onRetry={() => void push()} />
      <AdvanceNote outcome={visibleNote(note, key, now)} />
    </section>
  );
}
