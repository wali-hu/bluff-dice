import { RULES_SHORT } from "@/lib/rules";

import styles from "./RulesCard.module.css";

/** E6-R4: "How this works" in at most four lines, from the same constant as /how-to-play. Collapsible. */
export function RulesCard({ defaultOpen }: { defaultOpen: boolean }) {
  return (
    <details className={styles.card} open={defaultOpen}>
      <summary className={styles.summary}>How this works</summary>
      <RulesList />
    </details>
  );
}

/** The four rule lines as a list (also used on /how-to-play). */
export function RulesList() {
  return (
    <ol className={styles.list}>
      {RULES_SHORT.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ol>
  );
}
