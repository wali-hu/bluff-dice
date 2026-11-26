/**
 * E6-R4: the rules in four lines. The one source for the table page's "How this works" card and the /how-to-play
 * summary, so the two can never disagree. Every line matches what BluffDice enforces.
 */
export const RULES_SHORT = [
  "Bid on all the dice on the table, not just yours: at least Q dice show face F.",
  "On your turn, raise the bid (more dice, or the same number with a higher face) or call LIAR!",
  "LIAR! reveals every die on the table.",
  "Count the bid face: at least Q and the caller loses; fewer and the bidder loses.",
] as const;
