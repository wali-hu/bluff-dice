"use client";

import { createContext, useCallback, useContext, useMemo, useReducer, useRef, useState } from "react";
import type { Abi, Address, ContractFunctionArgs, ContractFunctionName, Hex, TransactionReceipt } from "viem";
import { usePublicClient, useWalletClient } from "wagmi";

import { toTxError, type TxError } from "@/lib/errors";
import { onboardingTimer } from "@/lib/stepTimer";

import { pinReadsTo } from "./readPin";
import { simulateAtPinnedBlock } from "./reads";
import { busyReason, gasWithMargin, initialTxState, isBusy, txReducer, type TxState } from "./txQueue";

export interface WriteRequest<
  abi extends Abi = Abi,
  functionName extends ContractFunctionName<abi, "nonpayable"> = ContractFunctionName<abi, "nonpayable">,
> {
  /** Short words for the UI, e.g. "Claim chips". */
  label: string;
  address: Address;
  abi: abi;
  functionName: functionName;
  args: ContractFunctionArgs<abi, "nonpayable", functionName>;
}

type AnyWrite = WriteRequest<Abi, string>;

/** Result of a write: the receipts on success, else the decoded error (null when it never started). */
export type TxOutcome<R> =
  | { readonly ok: true; readonly value: R }
  /**
   * `minedBlock`: set when the transaction was mined but reverted. `checkId`: an advancing write's own "checking"
   * (E6-A5); only `finishAdvance(..., checkId)` ends it.
   */
  | { readonly ok: false; readonly error: TxError | null; readonly minedBlock?: bigint; readonly checkId?: number };

interface TxQueueValue {
  state: TxState;
  busy: boolean;
  reason: string | null;
  /** Runs one write: simulate -> estimate -> wallet -> receipt. Resolves with the receipt when it succeeded. */
  run: <abi extends Abi, fn extends ContractFunctionName<abi, "nonpayable">>(
    request: WriteRequest<abi, fn>,
    options?: { advancing?: boolean },
  ) => Promise<TxOutcome<TransactionReceipt>>;
  /**
   * Several writes. `backToBack` (plain EOAs only, never EIP-7702 accounts) sends each one to the wallet without
   * waiting for the previous receipt; otherwise one at a time. Resolves with every receipt, or null on failure.
   */
  runBatch: (
    requests: readonly AnyWrite[],
    options: { backToBack: boolean; advancing?: boolean },
  ) => Promise<TxOutcome<TransactionReceipt[]>>;
  /**
   * E6-A2: the end of a phase-advancing step (deal, reveal, cancel, claim timeout). After a mined revert
   * ("checking") it becomes "alreadyDone" with `message`, or a real error when `message` is null. With no
   * transaction mined, an "already done" message is shown as a neutral notice.
   */
  finishAdvance: (label: string, message: string | null, checkId?: number) => void;
  /**
   * Holds the one-write mutex for a write that does not go through the reducer (the EIP-5792 batch, which has
   * its own status words). Resolves null without running `work` when another write is in flight.
   */
  runExclusive: <T>(label: string, work: () => Promise<T>) => Promise<T | null>;
  reset: () => void;
}

const TxQueueContext = createContext<TxQueueValue | null>(null);

export function TxQueueProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(txReducer, initialTxState);
  const publicClient = usePublicClient();
  const { data: walletClient } = useWalletClient();
  // Synchronous guard: two clicks in the same frame must not both pass the `busy` check.
  const lock = useRef(false);
  // E6-A2/A5: the id of a phase-advancing write that was mined but reverted while its caller re-reads the table;
  // no new write starts until finishAdvance with that id settles it.
  const checking = useRef<number | null>(null);
  const nextId = useRef(1);
  const [exclusiveLabel, setExclusiveLabel] = useState<string | null>(null);

  const runBatch = useCallback<TxQueueValue["runBatch"]>(
    async (requests, { backToBack, advancing = false }) => {
      if (requests.length === 0 || lock.current || checking.current !== null || !publicClient || !walletClient) {
        return { ok: false, error: null };
      }
      lock.current = true;
      const first = requests[0] as AnyWrite;
      const id = nextId.current++;
      dispatch({ type: "start", label: first.label, advancing, id });
      try {
        const account = walletClient.account.address;
        const calls = requests.map(
          (r) => ({ address: r.address, abi: r.abi, functionName: r.functionName, args: r.args, account }) as const,
        );

        async function prepare(call: (typeof calls)[number]): Promise<bigint> {
          // RPC-lag rule: after one of our receipts, simulate at a block >= it (a lagging node retries, never
          // answers from older state, e.g. an operator grant it has not seen yet).
          await simulateAtPinnedBlock(publicClient!, call);
          return gasWithMargin(await publicClient!.estimateContractGas(call as never));
        }
        async function send(call: (typeof calls)[number], gas: bigint): Promise<Hex> {
          onboardingTimer.prompt("transaction");
          // Fees are left to the wallet; the gas limit is explicit (never the wallet's own guess, see txQueue.ts).
          return walletClient!.writeContract({ ...call, gas, chain: walletClient!.chain } as never);
        }
        async function mined(hash: Hex): Promise<TransactionReceipt> {
          const receipt = await publicClient!.waitForTransactionReceipt({ hash });
          // E6-A5: a mined revert is a block this tab has seen too (later checks never read below it).
          pinReadsTo(receipt.blockNumber);
          return receipt;
        }

        const receipts: TransactionReceipt[] = [];
        if (backToBack) {
          // Prepare all, then prompt for each without waiting for receipts (about one block saved per write).
          const gases: bigint[] = [];
          for (const call of calls) gases.push(await prepare(call));
          dispatch({ type: "simulated" });
          dispatch({ type: "estimated", gas: gases[0] as bigint });
          const hashes: Hex[] = [];
          for (let i = 0; i < calls.length; i++) {
            if (i > 0)
              dispatch({ type: "nextPrompt", label: (requests[i] as AnyWrite).label, gas: gases[i] as bigint });
            const hash = await send(calls[i] as (typeof calls)[number], gases[i] as bigint);
            hashes.push(hash);
            dispatch({ type: "submitted", hash });
          }
          for (const hash of hashes) receipts.push(await mined(hash));
        } else {
          for (let i = 0; i < calls.length; i++) {
            if (i > 0) dispatch({ type: "start", label: (requests[i] as AnyWrite).label });
            const gas = await prepare(calls[i] as (typeof calls)[number]);
            dispatch({ type: "simulated" });
            dispatch({ type: "estimated", gas });
            const hash = await send(calls[i] as (typeof calls)[number], gas);
            dispatch({ type: "submitted", hash });
            const receipt = await mined(hash);
            receipts.push(receipt);
            if (receipt.status !== "success") break;
            if (i < calls.length - 1) {
              dispatch({ type: "mined", blockNumber: receipt.blockNumber, success: true });
            }
          }
        }
        const last = receipts[receipts.length - 1] as TransactionReceipt;
        const ok = receipts.length === requests.length && receipts.every((r) => r.status === "success");
        if (!ok && advancing) checking.current = id;
        dispatch({ type: "mined", blockNumber: last.blockNumber, success: ok });
        return ok
          ? { ok: true, value: receipts }
          : {
              ok: false,
              error: { kind: "revertedOnchain", message: "The transaction was mined but reverted." },
              minedBlock: last.blockNumber,
              ...(advancing ? { checkId: id } : {}),
            };
      } catch (error) {
        const txError = toTxError(error);
        dispatch({ type: "failed", error: txError });
        return { ok: false, error: txError };
      } finally {
        lock.current = false;
      }
    },
    [publicClient, walletClient],
  );

  const run = useCallback<TxQueueValue["run"]>(
    async (request, options) => {
      const outcome = await runBatch([request as unknown as AnyWrite], {
        backToBack: false,
        advancing: options?.advancing ?? false,
      });
      return outcome.ok ? { ok: true, value: outcome.value[0] as TransactionReceipt } : outcome;
    },
    [runBatch],
  );

  const runExclusive = useCallback<TxQueueValue["runExclusive"]>(async (label, work) => {
    if (lock.current || checking.current !== null) return null;
    lock.current = true;
    setExclusiveLabel(label);
    try {
      return await work();
    } finally {
      lock.current = false;
      setExclusiveLabel(null);
    }
  }, []);

  const reset = useCallback(() => dispatch({ type: "reset" }), []);

  const finishAdvance = useCallback<TxQueueValue["finishAdvance"]>((label, message, checkId) => {
    if (checking.current !== null) {
      // E6-A5: each transaction ends only its own "checking"; anything else waits.
      if (checkId !== checking.current) return;
      checking.current = null;
      dispatch(
        message === null ? { type: "revertConfirmed", id: checkId } : { type: "alreadyDone", message, id: checkId },
      );
      return;
    }
    if (message !== null) dispatch({ type: "notice", label, message });
  }, []);

  const value = useMemo<TxQueueValue>(
    () => ({
      state,
      busy: isBusy(state) || exclusiveLabel !== null,
      reason: exclusiveLabel ? `Finish "${exclusiveLabel}" in your wallet first.` : busyReason(state),
      run,
      runBatch,
      runExclusive,
      finishAdvance,
      reset,
    }),
    [state, run, runBatch, runExclusive, finishAdvance, reset, exclusiveLabel],
  );
  return <TxQueueContext.Provider value={value}>{children}</TxQueueContext.Provider>;
}

export function useTxQueue(): TxQueueValue {
  const value = useContext(TxQueueContext);
  if (!value) throw new Error("useTxQueue must be used inside <TxQueueProvider>");
  return value;
}
