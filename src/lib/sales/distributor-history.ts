// What stops a distributor from being deleted: any record of trade with them.

export interface DistributorHistoryCounts {
  invoices: number;
  payments: number;
  returns: number;
  slips: number;
  storeCredit: number;
  refunds: number;
}

const LABELS: Record<keyof DistributorHistoryCounts, [string, string]> = {
  invoices: ["invoice", "invoices"],
  payments: ["payment", "payments"],
  returns: ["return", "returns"],
  slips: ["slip", "slips"],
  storeCredit: ["store credit entry", "store credit entries"],
  refunds: ["refund", "refunds"],
};

/** "Has 3 invoices and 1 payment", or null when there is nothing in the way. */
export function describeDistributorHistory(counts: DistributorHistoryCounts): string | null {
  const parts = (Object.keys(LABELS) as (keyof DistributorHistoryCounts)[])
    .filter((key) => counts[key] > 0)
    .map((key) => `${counts[key]} ${LABELS[key][counts[key] === 1 ? 0 : 1]}`);
  if (!parts.length) return null;
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `Has ${list}`;
}
