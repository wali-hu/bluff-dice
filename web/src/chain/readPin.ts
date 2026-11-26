/**
 * The newest block this tab has seen one of its own transactions mined in. Reads after a receipt must come from
 * a block >= this one (BUILD-LOG Phase D: a load-balanced RPC can answer from an older block right after a
 * receipt). Module state: one value per tab, never decreases.
 */
let pinnedBlock: bigint | undefined;

export function pinReadsTo(blockNumber: bigint): void {
  if (pinnedBlock === undefined || blockNumber > pinnedBlock) pinnedBlock = blockNumber;
}

export function getPinnedBlock(): bigint | undefined {
  return pinnedBlock;
}

/**
 * E6-A5 (review MUST-FIX): the newest block this tab read the table view at. A push check must never read below
 * it: a lagging node could otherwise show an OLDER phase than the one on screen, and the app would wrongly say
 * "already moved". Kept apart from `pinnedBlock` so ordinary reads keep their current behaviour.
 */
let seenBlock: bigint | undefined;

export function noteSeenBlock(blockNumber: bigint): void {
  if (seenBlock === undefined || blockNumber > seenBlock) seenBlock = blockNumber;
}

/** max(our last receipt, the newest table-view read), or undefined when neither exists. */
export function getSeenBlock(): bigint | undefined {
  if (pinnedBlock === undefined) return seenBlock;
  if (seenBlock === undefined) return pinnedBlock;
  return pinnedBlock > seenBlock ? pinnedBlock : seenBlock;
}

/** Tests only. */
export function resetPinnedBlockForTests(): void {
  pinnedBlock = undefined;
  seenBlock = undefined;
}
