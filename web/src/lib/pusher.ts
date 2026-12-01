import { NO_SEAT, Phase } from "@/chain/reads";

/**
 * E6-A3 (part of E6-R6): who pushes a deal / reveal first, so that one viewer is prompted at a time. Seated humans
 * wait seat index × 20 s (seat 1 at once), all humans 60 s when the bot is seated (the bot pushes first),
 * spectators 90 s. The wait only orders the automatic prompt: "Push now" is never blocked by it, so a table can
 * never get stuck behind an offline first pusher. We cannot see another browser's pending transaction, so the
 * text never claims that someone IS sending.
 */
export const SEAT_STAGGER_SECONDS = 20;
export const HUMAN_WAIT_WITH_BOT_SECONDS = 60;
export const SPECTATOR_WAIT_SECONDS = 90;

export type PushStep = "deal" | "reveal";

const WORDS: Record<PushStep, { third: string; base: string }> = {
  deal: { third: "deals", base: "deal" },
  reveal: { third: "reveals", base: "reveal" },
};

export interface PushWait {
  /** Seconds this viewer waits before the automatic prompt (0 = the first pusher). */
  readonly waitSeconds: number;
  /** Seconds left, never negative. */
  readonly remainingSeconds: number;
  /** The seat expected to push first (the bot's seat when it is seated, else seat index 0). */
  readonly firstSeat: number;
  readonly text: string;
}

export function pushWait(input: {
  readonly step: PushStep;
  /** The viewer's seat index, NO_SEAT for spectators. */
  readonly mySeat: number;
  /** The bot's seat index, null when the bot is not at this table. */
  readonly botSeat: number | null;
  /** Seconds since the step became possible (PaidCheckRequested / LiarCalled). */
  readonly elapsedSeconds: number;
}): PushWait {
  const { step, mySeat, botSeat } = input;
  const spectator = mySeat === NO_SEAT;
  const firstSeat = botSeat ?? 0;
  const waitSeconds = spectator
    ? SPECTATOR_WAIT_SECONDS
    : botSeat !== null
      ? mySeat === botSeat
        ? 0
        : HUMAN_WAIT_WITH_BOT_SECONDS
      : mySeat * SEAT_STAGGER_SECONDS;
  const elapsed = Number.isFinite(input.elapsedSeconds) ? Math.max(0, Math.floor(input.elapsedSeconds)) : 0;
  const remainingSeconds = Math.max(0, waitSeconds - elapsed);
  const w = WORDS[step];

  let text: string;
  if (!spectator && mySeat === firstSeat) {
    text = `You ${w.base} first.`;
  } else {
    const who = botSeat !== null ? "The bot" : `Seat ${firstSeat + 1}`;
    text =
      remainingSeconds > 0
        ? `${who} ${w.third} first. If the table has not moved in ${remainingSeconds} s, you can ${w.base}.`
        : `${who} ${w.third} first. The table has not moved, so you can ${w.base} now.`;
  }
  return { waitSeconds, remainingSeconds, firstSeat, text };
}

/** The push button is never disabled by the wait (owner, 2026-11-25): only a missing wallet or a busy write block it. */
export function pushButtonDisabled(input: { readonly canWrite: boolean; readonly busy: boolean }): boolean {
  return !input.canWrite || input.busy;
}

/** The phase in which each push is still to be done. */
const PUSH_PHASE: Record<PushStep, number> = { deal: Phase.AwaitingPaidProof, reveal: Phase.AwaitingReveal };

export interface AutoPush {
  /** Start the free public decrypt now (every viewer, as soon as the step exists on chain). */
  readonly prefetch: boolean;
  /** Open the wallet now: the own wait is over (once per step) or "Push now" was pressed. */
  readonly prompt: boolean;
  /** Who goes first and the time left (E6-A3), null when the step is not (or no longer) open. */
  readonly wait: PushWait | null;
}

/**
 * E6-R6: the automatic pusher election. Every viewer prefetches the decrypt at once; only the wallet prompt is
 * staggered (pushWait). The automatic prompt comes once per step (`autoTried`), "Push now" any time; never for a
 * disconnected viewer (`canWrite` false) and never once the table on screen moved past the step. The re-read at the
 * chain head right before the wallet opens is runAdvance's (E6-A1).
 */
export function autoPush(input: {
  readonly step: PushStep;
  readonly phase: number;
  readonly mySeat: number;
  readonly botSeat: number | null;
  readonly elapsedSeconds: number;
  readonly canWrite: boolean;
  readonly autoTried: boolean;
  readonly pushNow: boolean;
}): AutoPush {
  if (input.phase !== PUSH_PHASE[input.step]) return { prefetch: false, prompt: false, wait: null };
  const wait = pushWait(input);
  const due = !input.autoTried && wait.remainingSeconds === 0;
  return { prefetch: true, prompt: input.canWrite && (input.pushNow || due), wait };
}
