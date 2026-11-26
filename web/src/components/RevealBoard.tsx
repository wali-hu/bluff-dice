import type { RevealView } from "@/lib/verdict";
import { bidSentence, faceWord } from "@/lib/words";

import { BoneDie } from "./BoneDie";
import { DiceRow } from "./DiceRow";
import styles from "./RevealBoard.module.css";

/**
 * E6-R1: the reveal. Every seat's five dice face-up (only once the view is "revealed", i.e. after RoundRevealed on
 * a real table), the bid-face dice lit, the tally and the one-sentence verdict. A recount that disagrees with the
 * contract shows "mismatch" instead of the verdict; a timeout round says the dice stay encrypted.
 */
export function RevealBoard({
  view,
  seatName,
  verifiedLabel = "Verified onchain: the contract checked the KMS proof for these dice.",
}: {
  view: RevealView;
  seatName: (seat: number) => string;
  /** The line under the verdict; the practice round passes its own. */
  verifiedLabel?: string;
}) {
  if (view.kind === "none") return null;

  if (view.kind === "timeout") {
    return (
      <section className={styles.board} aria-labelledby="reveal-title">
        <h2 id="reveal-title" className={styles.title}>
          The dice
        </h2>
        <p className={styles.note}>{view.text}</p>
      </section>
    );
  }

  if (view.kind === "error") {
    return (
      <section className={styles.board} aria-labelledby="reveal-title">
        <h2 id="reveal-title" className={styles.title}>
          The dice
        </h2>
        <p className={styles.mismatch} role="alert">
          {view.message}
        </p>
      </section>
    );
  }

  if (view.kind === "pending") {
    return (
      <section className={styles.board} aria-labelledby="reveal-title">
        <h2 id="reveal-title" className={styles.title}>
          LIAR! was called
        </h2>
        <p className={styles.note}>
          On the bid: {bidSentence({ ...view.bid, playerCount: view.playerCount })} Every die is now being decrypted by
          the KMS; the dice appear here once the contract has checked the proof.
        </p>
      </section>
    );
  }

  const tallyFace = faceWord(view.bid.face, view.kind === "revealed" ? view.count : 2);
  return (
    <section className={styles.board} aria-labelledby="reveal-title">
      <h2 id="reveal-title" className={styles.title}>
        The reveal
      </h2>
      <p className={styles.note}>Bid: {bidSentence({ ...view.bid, playerCount: view.playerCount })}</p>
      <ol className={styles.seats}>
        {view.seats.map((s) => {
          const matches = s.dice.filter((d) => d.lit).length;
          return (
            <li key={s.seat} className={styles.seat}>
              <span className={styles.seatName}>
                {seatName(s.seat)}
                <span className={styles.matches}>
                  {" "}
                  · {matches} {faceWord(view.bid.face, matches)}
                </span>
              </span>
              <DiceRow label={`${seatName(s.seat)}: revealed dice`}>
                {s.dice.map((d, i) => (
                  <BoneDie key={i} face={d.face} lit={d.lit} />
                ))}
              </DiceRow>
            </li>
          );
        })}
      </ol>
      {view.kind === "revealed" ? (
        <>
          <p className={styles.tally}>
            Total: <strong>{view.count}</strong> {tallyFace}
          </p>
          <p className={`${styles.verdict} ${view.bidTrue ? styles.callerLost : styles.bidderLost}`}>{view.sentence}</p>
          <p className={styles.verified}>{verifiedLabel}</p>
        </>
      ) : (
        <p className={styles.mismatch} role="alert">
          {view.text}
        </p>
      )}
    </section>
  );
}
