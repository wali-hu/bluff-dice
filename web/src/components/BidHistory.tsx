import { ETHERSCAN_BASE_URL } from "@/config/links";
import type { HistoryView } from "@/lib/timeline";
import { bidSentence } from "@/lib/words";

import styles from "./GameTable.module.css";

/**
 * Bids newest first (BidPlaced events); degraded: the current bid read from the contract. Every bid is a sentence
 * over all of this table's dice (E6-R2).
 */
export function BidHistory({
  view,
  seatName,
  playerCount,
}: {
  view: HistoryView;
  seatName: (who: string | number) => string;
  /** This table's player count: the sentence counts playerCount × 5 dice. */
  playerCount: number;
}) {
  if (view.kind === "degraded") {
    return (
      <section aria-labelledby="bids-title">
        <h2 id="bids-title" className={styles.sectionTitle}>
          Bids
        </h2>
        <p className={styles.muted}>
          {view.current
            ? `Current bid by ${seatName(view.current.bidderSeat)}: ${bidSentence({ ...view.current, playerCount })}`
            : "No bid yet."}{" "}
          Bid history is unavailable right now; the current bid comes straight from the contract.
        </p>
      </section>
    );
  }
  return (
    <section aria-labelledby="bids-title">
      <h2 id="bids-title" className={styles.sectionTitle}>
        Bids
      </h2>
      {view.bids.length === 0 ? (
        <p className={styles.muted}>No bid yet.</p>
      ) : (
        <ol className={styles.history}>
          {view.bids.map((b, i) => (
            <li key={`${b.txHash}:${b.logIndex}`} className={i === 0 ? styles.latestBid : undefined}>
              <span className={styles.bidText}>{bidSentence({ quantity: b.quantity, face: b.face, playerCount })}</span>{" "}
              <span className={styles.bidBy}>by {seatName(b.bidder)}</span>{" "}
              <a
                href={`${ETHERSCAN_BASE_URL}/tx/${b.txHash}`}
                target="_blank"
                rel="noopener noreferrer"
                className={styles.txLink}
              >
                tx
              </a>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
