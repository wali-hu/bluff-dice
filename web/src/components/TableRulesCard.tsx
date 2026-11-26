"use client";

import { useEffect, useState } from "react";

import { markRulesSeen, rulesSeenInThisTab } from "@/lib/rulesSeen";

import { RulesCard } from "./RulesCard";

/**
 * The rules card on /table/[id]: open on the first table visit in this tab, closed after that (E6-R4). GameTable
 * only renders after the table was read in the browser (never in the prerendered HTML), so reading the flag in the
 * first render is safe; on the server it reads as "not seen" (open).
 */
export function TableRulesCard() {
  const [seen] = useState(() => typeof window !== "undefined" && rulesSeenInThisTab());
  useEffect(() => markRulesSeen(), []);
  return <RulesCard defaultOpen={!seen} />;
}
