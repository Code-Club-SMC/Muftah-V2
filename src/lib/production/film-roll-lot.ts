import Big from "big.js";
import type { LotBalance } from "@/lib/inventory/material-lots";

const byAge = (a: LotBalance, b: LotBalance) =>
  new Date(a.firstPurchasedAt).getTime() - new Date(b.firstPurchasedAt).getTime() || a.lotId.localeCompare(b.lotId);

// A new roll leaves stock whole, oldest stock first. When the oldest lot has less than the roll,
// its last kg are used up first and the rest comes from the next lot. Null when stock is short.
export function rollLotPicks(lots: LotBalance[], weightKg: string) {
  let left = new Big(weightKg);
  const picks: (LotBalance & { take: string })[] = [];
  for (const lot of [...lots].sort(byAge)) {
    if (left.lte(0)) break;
    const have = new Big(lot.quantity);
    if (have.lte(0)) continue;
    const take = have.lt(left) ? have : left;
    picks.push({ ...lot, take: take.toFixed(3) });
    left = left.minus(take);
  }
  return left.gt(0) ? null : picks;
}
