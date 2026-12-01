import type { Hex } from "viem";

/**
 * E6-R6: the public decrypt starts as soon as a push step exists, before the wallet prompt. The result is kept for
 * EXACTLY the handle list it was asked for (same handles, same order): the push later reads the list again from
 * the contract view at its check block and reuses the result only if that list is identical, so the E5-R16 rule
 * holds (handles only from the views, KMS bytes passed on unmodified). A failed decrypt is not kept.
 */
export interface DecryptResult {
  readonly abiEncoded: Hex;
  readonly proof: Hex;
}

const MAX_ENTRIES = 4;

export function createDecryptCache() {
  const entries = new Map<string, Promise<DecryptResult>>();
  return {
    get(handles: readonly Hex[], decrypt: (handles: readonly Hex[]) => Promise<DecryptResult>) {
      const key = handles.map((h) => h.toLowerCase()).join(",");
      const hit = entries.get(key);
      if (hit) return hit;
      const pending = decrypt(handles).catch((error: unknown) => {
        entries.delete(key);
        throw error;
      });
      entries.set(key, pending);
      while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value as string);
      return pending;
    },
  };
}

/** One cache per tab. */
export const decryptCache = createDecryptCache();
