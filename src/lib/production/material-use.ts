import Big from "big.js";
import { lotQuantity, type LotBalance } from "@/lib/inventory/material-lots";

type Reason = { readonly code: string; readonly label: string };

export const MIXING_REASONS = [
  { code: "spill", label: "Spill" },
  { code: "leak", label: "Leak" },
  { code: "measuring_error", label: "Measuring error" },
  { code: "machine_fault", label: "Machine fault" },
  { code: "moisture_loss", label: "Moisture loss" },
  { code: "other", label: "Other" },
] as const;
export const PACKING_REASONS = [
  { code: "broken", label: "Broken" },
  { code: "torn", label: "Torn" },
  { code: "misprint", label: "Misprint" },
  { code: "machine_fault", label: "Machine fault" },
  { code: "other", label: "Other" },
] as const;
export const POWDER_LOSS_REASONS = [
  { code: "spill", label: "Spill" },
  { code: "machine_fault", label: "Machine fault" },
  { code: "stuck_in_machine", label: "Stuck in machine" },
  { code: "other", label: "Other" },
] as const;
export const ADJUSTMENT_REASONS = [
  { code: "damaged", label: "Damaged" },
  { code: "spilled", label: "Spilled" },
  { code: "expired", label: "Expired" },
  { code: "count_short", label: "Count short" },
  { code: "count_over", label: "Count over" },
  { code: "other", label: "Other" },
] as const;

export function reasonCodes<T extends readonly Reason[]>(list: T) {
  return list.map((reason) => reason.code) as unknown as [T[number]["code"], ...T[number]["code"][]];
}

export function reasonLabel(list: readonly Reason[], code: string | null | undefined) {
  return list.find((reason) => reason.code === code)?.label ?? code ?? "";
}

export function checkReason(list: readonly Reason[], code: string | null | undefined, note: string | null | undefined, what: string) {
  if (!code) return `Pick a reason for ${what}`;
  if (!list.some((reason) => reason.code === code)) return `Pick a reason from the list for ${what}`;
  if (code === "other" && !note?.trim()) return `Write a note for "Other" on ${what}`;
  return null;
}

const ADDING = new Set(["count_over", "other"]);
export function adjustmentReasonsFor(adding: boolean) {
  return ADJUSTMENT_REASONS.filter((reason) => (adding ? ADDING.has(reason.code) : reason.code !== "count_over"));
}

export function checkAdjustmentReason(code: string | null | undefined, note: string | null | undefined, adding: boolean) {
  const error = checkReason(ADJUSTMENT_REASONS, code, note, "this adjustment");
  if (error) return error;
  if (!adjustmentReasonsFor(adding).some((reason) => reason.code === code))
    return `${reasonLabel(ADJUSTMENT_REASONS, code)} can't be used when ${adding ? "adding" : "removing"} stock`;
  return null;
}

export function mixingUseChange(formula: string, used: string) {
  const diff = new Big(lotQuantity(used, "Used")).minus(formula);
  if (diff.gt(0)) return { kind: "extra" as const, quantity: diff.toFixed(3) };
  if (diff.lt(0)) return { kind: "leftover" as const, quantity: diff.abs().toFixed(3) };
  return { kind: "same" as const, quantity: "0.000" };
}

// Counted packaging: the operator types the count taken for this packing.
// Above needed is loss and needs a reason. Below needed is allowed: the packs exist,
// so stock still gives the needed count. Nothing goes back to stock.
export function checkTakenPieces(input: { name: string; needed: string; taken: string; reason?: string | null; note?: string | null }) {
  if (!input.taken.trim()) return [`${input.name}: enter the count taken`];
  let taken: Big;
  try { taken = new Big(lotQuantity(input.taken)); } catch { return [`${input.name}: enter the count taken as a number with up to 3 decimals`]; }
  if (taken.gt(input.needed)) {
    const error = checkReason(PACKING_REASONS, input.reason, input.note, `extra ${input.name}`);
    return error ? [error] : [];
  }
  return [];
}

export function piecesUse(needed: string, taken: string) {
  const need = new Big(needed);
  const got = new Big(lotQuantity(taken, "Count taken"));
  const zero = new Big(0);
  return {
    fromStock: (got.gt(need) ? got : need).toFixed(3),
    loss: (got.gt(need) ? got.minus(need) : zero).toFixed(3),
    short: (need.gt(got) ? need.minus(got) : zero).toFixed(3),
  };
}

// Packaging bought in KG but used by count (pouches, bags): the operator types whole pieces taken,
// and stock gives pieces times the grams of one pack, as KG. Above needed is loss, the same as counted packaging.
function packGrams(gramsPerPack: string | null) {
  try { return new Big(gramsPerPack || 0); } catch { return new Big(0); }
}
export function checkKgPieces(input: { name: string; needed: string; taken: string; gramsPerPack: string | null; reason?: string | null; note?: string | null }) {
  if (packGrams(input.gramsPerPack).lte(0)) return [`${input.name}: set the weight of one pack in material setup`];
  if (input.taken.trim() && !/^\d+$/.test(input.taken.trim())) return [`${input.name}: enter the count taken as a whole number`];
  const errors = checkTakenPieces(input);
  if (errors.length) return errors;
  if (new Big(kgPiecesUse(input).stockKg).lte(0)) return [`${input.name}: the count taken weighs less than 0.001 kg`];
  return [];
}
export function kgPiecesUse(input: { needed: string; taken: string; gramsPerPack: string | null }) {
  const grams = packGrams(input.gramsPerPack);
  const pieces = piecesUse(input.needed, input.taken);
  const kg = (value: string) => new Big(value).times(grams).div(1000).round(3, Big.roundHalfUp).toFixed(3);
  return { ...pieces, stockKg: kg(pieces.fromStock), lossKg: kg(pieces.loss) };
}

// What one batch took at start, per chemical, in the order it took it.
export function groupFormulaUse(rows: { chemicalId: string; lotId: string; quantity: string; unitPrice: string; firstPurchasedAt: Date | string }[]) {
  const grouped = new Map<string, { formula: string; takenLots: LotBalance[] }>();
  for (const row of rows) {
    const entry = grouped.get(row.chemicalId) ?? { formula: "0.000", takenLots: [] };
    entry.formula = new Big(entry.formula).plus(row.quantity).toFixed(3);
    const lot = entry.takenLots.find((item) => item.lotId === row.lotId);
    if (lot) lot.quantity = new Big(lot.quantity).plus(row.quantity).toFixed(3);
    else entry.takenLots.push({ lotId: row.lotId, quantity: new Big(row.quantity).toFixed(3), unitPrice: row.unitPrice, firstPurchasedAt: row.firstPurchasedAt });
    grouped.set(row.chemicalId, entry);
  }
  return grouped;
}
