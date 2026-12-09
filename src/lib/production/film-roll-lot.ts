import { oldestFirstPicks, type LotBalance } from "@/lib/inventory/material-lots";

// A new roll leaves stock whole, oldest stock first: when the oldest lot has less than the roll,
// its last kg are used up first and the rest comes from the next lot. Lots are in oldest-first order,
// as stock lists them. Null when stock is short.
export function rollLotPicks(lots: LotBalance[], weightKg: string) {
  const picks = oldestFirstPicks(weightKg, lots);
  if (!picks.length) return null;
  return picks.map((pick) => ({ ...lots.find((lot) => lot.lotId === pick.lotId)!, take: pick.quantity }));
}
