import { panelNote, type AdvanceOutcome } from "@/lib/advance";

import styles from "./GameTable.module.css";

/** A deal / reveal / cancel / claim outcome that belongs to its panel (see `panelNote`): neutral or red, never green. */
export function AdvanceNote({ outcome }: { outcome: AdvanceOutcome | null }) {
  const note = panelNote(outcome);
  if (!note) return null;
  return note.tone === "error" ? (
    <p className={styles.errorText} role="alert">
      {note.message}
    </p>
  ) : (
    <p className={styles.muted} role="status">
      {note.message}
    </p>
  );
}
