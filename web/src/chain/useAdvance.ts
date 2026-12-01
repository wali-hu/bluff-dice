"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import type { PublicClient } from "viem";
import { useConnection, usePublicClient } from "wagmi";

import { useFheClient } from "@/fhe/FheProvider";
import { advanceLock, pickMover, runAdvance, UNCHECKED, type AdvanceOutcome, type AdvanceStep } from "@/lib/advance";
import { decryptCache } from "@/lib/decryptCache";
import { toTxError } from "@/lib/errors";

import { scanGameLogs, type GameLog } from "./logs";
import { getPinnedBlock, getSeenBlock } from "./readPin";
import { getPaidHandlesAt, getRevealHandlesAt, getTableAt, readHeadAtLeast, withLagRetry } from "./reads";
import { useTxQueue } from "./TxQueueProvider";

/**
 * How far back the mover is searched (~80 min of 12 s blocks). The awaiting phases last until someone acts (the
 * proof deadline only allows a cancel), but the race this names is seconds old; and if the step's start event is
 * older than the window, every log in the window is newer than it, so pickMover still reads only this step.
 */
const MOVER_WINDOW = 400n;

const LABELS: Record<AdvanceStep, string> = {
  deal: "Deal the dice",
  reveal: "Reveal the dice",
  cancel: "Cancel the table",
  claimTimeout: "Claim the timeout",
};

/**
 * E6-A5: this step's own moving event (pickMover: after the event that started the step) and the sender of its
 * transaction. `{ event: null, from: null }` when there is none; throws when the lookup fails.
 */
async function findMover(
  client: PublicClient,
  step: AdvanceStep,
  tableId: bigint,
): Promise<{ event: string | null; from: string | null }> {
  const head = await readHeadAtLeast(client, getPinnedBlock() ?? 0n);
  const from = head > MOVER_WINDOW ? head - MOVER_WINDOW : 0n;
  const chunks: GameLog[][] = [];
  for await (const { logs } of scanGameLogs(client, {
    fromBlock: from,
    toBlock: head,
    newestFirst: true,
    span: 100n,
  })) {
    chunks.unshift(logs);
  }
  const mover = pickMover(chunks.flat(), { step, tableId });
  if (!mover) return { event: null, from: null };
  const tx = await withLagRetry(() => client.getTransaction({ hash: mover.txHash }));
  return { event: mover.event, from: tx.from };
}

/**
 * E6 addendum: deal / reveal / cancel / claim timeout through `runAdvance` (lib/advance.ts), with the real chain,
 * KMS and wallet plugged in. One step at a time per tab (advanceLock: a second press returns null and changes
 * nothing). Always settles its own TxQueue "checking" (finishAdvance with its checkId), even when a step throws.
 */
export function useAdvance() {
  const client = usePublicClient();
  const fhe = useFheClient();
  const tx = useTxQueue();
  const { address } = useConnection();
  const queryClient = useQueryClient();
  const { run, finishAdvance } = tx;

  return useCallback(
    async (step: AdvanceStep, tableId: bigint, players: readonly string[]): Promise<AdvanceOutcome | null> => {
      if (!client || !address) return null;
      return advanceLock.run(async () => {
        let out: AdvanceOutcome | null = null;
        let checkId: number | undefined;
        try {
          out = await runAdvance({
            step,
            tableId,
            players,
            seenBlock: getSeenBlock() ?? 0n,
            readHead: () => readHeadAtLeast(client, 0n),
            readTableAt: (block) => getTableAt(client, tableId, block),
            readHandlesAt: (block) =>
              step === "deal" ? getPaidHandlesAt(client, tableId, block) : getRevealHandlesAt(client, tableId, block),
            // E6-R6: a decrypt prefetched for exactly this handle list is reused; bytes are never changed.
            publicDecrypt: (handles) => decryptCache.get(handles, (h) => fhe.publicDecrypt(h)),
            simulateAt: async (write, block) => {
              try {
                await withLagRetry(() =>
                  client.simulateContract({ ...write, account: address, blockNumber: block } as never),
                );
                return { ok: true as const };
              } catch (error) {
                return { ok: false as const, error: toTxError(error) };
              }
            },
            send: async (write) => {
              const sent = await run(write as never, { advancing: true });
              if (!sent.ok) checkId = sent.checkId;
              return sent;
            },
            whoMoved: () => findMover(client, step, tableId),
          });
          return out;
        } finally {
          // The queue shows "already done" / "could not check" (one place for those notices). A mined revert we
          // could not classify (a throw after the send) is neutral too, never red (E6-A5).
          const neutral =
            out?.result === "alreadyDone" || out?.result === "unchecked"
              ? out.message
              : out === null && checkId !== undefined
                ? UNCHECKED
                : null;
          finishAdvance(LABELS[step], neutral, checkId);
          void queryClient.invalidateQueries();
        }
      });
    },
    [client, address, fhe, run, finishAdvance, queryClient],
  );
}

/**
 * E6-R6: start the free public decrypt for a deal / reveal as soon as the step exists, before any wallet prompt.
 * The handle list comes from the contract view (E5-R16) at a block >= what this tab has seen.
 */
export function usePrefetchDecrypt() {
  const client = usePublicClient();
  const fhe = useFheClient();
  return useCallback(
    async (kind: "deal" | "reveal", tableId: bigint): Promise<void> => {
      if (!client) return;
      const block = await readHeadAtLeast(client, getSeenBlock() ?? 0n);
      const handles =
        kind === "deal"
          ? await getPaidHandlesAt(client, tableId, block)
          : await getRevealHandlesAt(client, tableId, block);
      if (handles.length === 0 || handles.some((h) => /^0x0{64}$/i.test(h))) return;
      await decryptCache.get(handles, (h) => fhe.publicDecrypt(h));
    },
    [client, fhe],
  );
}
