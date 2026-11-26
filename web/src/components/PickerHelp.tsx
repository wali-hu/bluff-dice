import { BID_RULE_TEXT } from "@/lib/bidRules";
import { bidSentence, pickerHelper } from "@/lib/words";

import styles from "./GameTable.module.css";

/**
 * E6-R3: what the bid picker explains: the raise rule, the selected bid as a sentence, and how many of the bid face
 * the viewer holds (own decrypted dice only; "Unlock to see" while locked; nothing for spectators).
 */
export function PickerHelp({
  playerCount,
  quantity,
  face,
  ownFaces,
  seated,
}: {
  playerCount: number;
  quantity: number;
  /** null while no face is chosen. */
  face: number | null;
  ownFaces: readonly number[] | null;
  seated: boolean;
}) {
  const helper = face === null ? null : pickerHelper({ playerCount, face, ownFaces, seated });
  return (
    <div className={styles.pickerHelp}>
      <p className={styles.rule}>{BID_RULE_TEXT}</p>
      {face !== null ? (
        <p className={styles.bidSentence} aria-live="polite">
          {bidSentence({ quantity, face, playerCount })}
        </p>
      ) : null}
      {helper ? (
        <p className={styles.helper}>
          {helper.total}
          {helper.hold ? <> {helper.hold}</> : null}
        </p>
      ) : null}
    </div>
  );
}
