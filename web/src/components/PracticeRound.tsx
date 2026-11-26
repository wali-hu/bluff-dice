"use client";

import { useEffect, useState } from "react";

import {
  computerTurn,
  PRACTICE_PLAYERS,
  practiceRevealView,
  playerBid,
  playerLiar,
  startPractice,
  type PracticeState,
  type Who,
} from "@/lib/practice";
import { bidSentence } from "@/lib/words";

import { BidChooser } from "./BidChooser";
import { BoneDie } from "./BoneDie";
import { CipherDie } from "./CipherDie";
import { DiceRow } from "./DiceRow";
import tableStyles from "./GameTable.module.css";
import styles from "./PracticeRound.module.css";
import { RevealBoard } from "./RevealBoard";

export const PRACTICE_LABEL = "Practice: nothing goes on chain and these dice are not encrypted.";
/** A short pause so the computer's move reads as a move, not a flicker. */
const COMPUTER_PAUSE_MS = 900;

const NAMES: Record<Who, string> = { you: "You", computer: "Computer" };

/**
 * E6-R5: a wallet-free practice round (local dice, local state, no network, no storage). Same bid rule, bid
 * sentences, picker helper and reveal board as a real table.
 */
export function PracticeRound() {
  const [state, setState] = useState<PracticeState | null>(null);
  const [games, setGames] = useState(0);

  // The computer moves after a short pause; the timer is dropped if the round changes first.
  useEffect(() => {
    if (!state || state.phase !== "bidding" || state.turn !== "computer") return;
    const timer = setTimeout(() => setState((s) => (s ? computerTurn(s) : s)), COMPUTER_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [state]);

  function start() {
    // The opener alternates: you open the first game, the computer the second, ...
    setState(startPractice({ first: games % 2 === 0 ? "you" : "computer" }));
    setGames((n) => n + 1);
  }

  const last = state?.bids[state.bids.length - 1];
  const yourTurn = state?.phase === "bidding" && state.turn === "you";

  return (
    <section className={styles.practice} aria-labelledby="practice-title">
      <h2 id="practice-title" className={styles.heading}>
        Practice round
      </h2>
      <p className={styles.label}>{PRACTICE_LABEL}</p>

      {state === null ? (
        <>
          <p className={styles.muted}>
            You against a computer player, five dice each. About 30 seconds, no wallet needed.
          </p>
          <button type="button" className="button button-primary" onClick={start}>
            Start a practice round
          </button>
        </>
      ) : (
        <>
          <div className={styles.cup}>
            <span className={styles.cupName}>Computer</span>
            {state.phase === "revealed" ? null : (
              <DiceRow label="Computer: 5 hidden dice">
                {Array.from({ length: 5 }, (_, i) => (
                  <CipherDie key={i} seed={300 + i} label="Computer's die: hidden until LIAR!" />
                ))}
              </DiceRow>
            )}
          </div>
          <div className={styles.cup}>
            <span className={styles.cupName}>Your dice</span>
            {state.phase === "revealed" ? null : (
              <DiceRow label="Your dice">
                {state.player.map((face, i) => (
                  <BoneDie key={i} face={face} />
                ))}
              </DiceRow>
            )}
          </div>

          <section aria-labelledby="practice-bids">
            <h3 id="practice-bids" className={styles.subheading}>
              Bids
            </h3>
            {state.bids.length === 0 ? (
              <p className={styles.muted}>No bid yet.</p>
            ) : (
              <ol className={tableStyles.history}>
                {[...state.bids].reverse().map((b, i) => (
                  <li key={state.bids.length - i} className={i === 0 ? tableStyles.latestBid : undefined}>
                    <span className={tableStyles.bidText}>
                      {bidSentence({ quantity: b.quantity, face: b.face, playerCount: PRACTICE_PLAYERS })}
                    </span>{" "}
                    <span className={tableStyles.bidBy}>by {b.by === "you" ? "you" : "the computer"}</span>
                  </li>
                ))}
              </ol>
            )}
          </section>

          {state.phase === "bidding" ? (
            <div className={styles.actions} aria-live="polite">
              {yourTurn ? (
                <>
                  <p className={tableStyles.yourTurn}>Your turn.</p>
                  <BidChooser
                    key={`${last?.quantity ?? 0}:${last?.face ?? 0}`}
                    ctx={{
                      playerCount: PRACTICE_PLAYERS,
                      prevQuantity: last?.quantity ?? 0,
                      prevFace: last?.face ?? 0,
                    }}
                    ownFaces={state.player}
                    seated
                    onBid={(q, f) => {
                      const out = playerBid(state, q, f);
                      if (out.ok) setState(out.state);
                    }}
                  />
                  {last ? (
                    <button
                      type="button"
                      className={`button ${tableStyles.liar}`}
                      onClick={() => {
                        const out = playerLiar(state);
                        if (out.ok) setState(out.state);
                      }}
                    >
                      LIAR!
                    </button>
                  ) : (
                    <p className={styles.muted}>You open: there is no bid to challenge yet.</p>
                  )}
                </>
              ) : (
                <p className={styles.muted}>The computer is thinking…</p>
              )}
            </div>
          ) : (
            <>
              <RevealBoard
                view={practiceRevealView(state)}
                seatName={(seat) => (seat === 0 ? "You" : "Computer")}
                verifiedLabel={`${NAMES[state.caller ?? "you"]} called LIAR! Practice dice: nothing was encrypted or checked onchain.`}
              />
              <p className={styles.result}>{state.loser === "you" ? "You lost this round." : "You won this round."}</p>
              <button type="button" className="button button-primary" onClick={start}>
                Play again
              </button>
            </>
          )}
        </>
      )}
    </section>
  );
}
