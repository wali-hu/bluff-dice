/**
 * E6-R4: "the rules card was shown in this tab". The only thing stored is the flag "1" in sessionStorage (no game
 * data); storage errors (private mode, blocked storage) just keep the card open.
 */
export const RULES_SEEN_KEY = "bluff.rulesSeen";

export function rulesSeenInThisTab(): boolean {
  try {
    return window.sessionStorage.getItem(RULES_SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function markRulesSeen(): void {
  try {
    window.sessionStorage.setItem(RULES_SEEN_KEY, "1");
  } catch {
    // Storage unavailable: the card opens again on the next visit.
  }
}
