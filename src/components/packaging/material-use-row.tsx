import Big from "big.js";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { PACKING_REASONS, checkKgPieces, checkTakenPieces, kgPiecesUse, piecesUse } from "@/lib/production/material-use";
import { filmRollUse } from "@/lib/production/film-rolls";
import { effectiveRolls, rollsInput, type FilmRollDraft } from "./packing-draft";

// byCount: KG packaging used by count (pieces taken) instead of on a reel. Rolls are kept for switching back.
export type MaterialUseDraft = { taken: string; reason: string; note: string; rolls: FilmRollDraft[]; byCount?: boolean };
export const emptyMaterialUse = (): MaterialUseDraft => ({ taken: "", reason: "", note: "", rolls: [], byCount: false });
type RowInput = { name: string; measuredInKg: boolean; needed: string; gramsPerShopper: string | null; value: MaterialUseDraft | undefined; openRoll?: { id: string; remainingKg: string } | null };

const count = (value: number) => value.toLocaleString("en-US");
// KG packaging goes on a reel unless the operator chose to count it.
export const usesRolls = (input: { measuredInKg: boolean; value: MaterialUseDraft | undefined }) => input.measuredInKg && !input.value?.byCount;

function filmFor(input: RowInput) {
  return filmRollUse({ name: input.name, rolls: rollsInput(effectiveRolls(input.value?.rolls ?? [], input.openRoll ?? null)), totalPacks: Number(input.needed), gramsPerPack: input.gramsPerShopper });
}

// KG left on the last roll when this packing leaves it on the machine unfinished. Null when finished or not yet valid.
export function rollsLeftOn(input: RowInput) {
  try {
    const last = filmFor(input).rolls.at(-1);
    return last && !last.finished ? new Big(last.leftKg).toString() : null;
  } catch {
    return null;
  }
}

// What leaves stock: for film, the new rolls put on (whole); for counted packaging, the larger of taken
// and needed, which the lot picks must add up to; for KG packaging by count, that count's KG.
// Blank until the operator has typed enough to know.
export function stockOutFor(input: RowInput) {
  try {
    if (usesRolls(input)) return new Big(filmFor(input).newStockKg).toString();
    if (!input.value?.taken.trim()) return "";
    if (input.measuredInKg) {
      if (!/^\d+$/.test(input.value.taken.trim())) return "";
      const kg = new Big(kgPiecesUse({ needed: input.needed, taken: input.value.taken, gramsPerPack: input.gramsPerShopper }).stockKg);
      return kg.gt(0) ? kg.toString() : "";
    }
    return new Big(piecesUse(input.needed, input.value.taken).fromStock).toString();
  } catch {
    return "";
  }
}

export function materialUseErrors(input: RowInput) {
  if (usesRolls(input)) {
    try { filmFor(input); return []; }
    catch (caught) { return [caught instanceof Error ? caught.message : `${input.name}: check the rolls`]; }
  }
  if (input.measuredInKg)
    return checkKgPieces({ name: input.name, needed: input.needed, taken: input.value?.taken ?? "", gramsPerPack: input.gramsPerShopper, reason: input.value?.reason, note: input.value?.note });
  return checkTakenPieces({ name: input.name, needed: input.needed, taken: input.value?.taken ?? "", reason: input.value?.reason, note: input.value?.note });
}

// Packs times grams of one pack, as KG. Null until both are known.
export function packsWeightKg(packs: string, gramsPerShopper: string | null) {
  try {
    const grams = new Big(gramsPerShopper || 0);
    const packCount = new Big(packs || 0);
    if (grams.lte(0) || packCount.lte(0)) return null;
    return packCount.times(grams).div(1000).toFixed(3);
  } catch {
    return null;
  }
}

// Loss must stand out from the grey helper text around it.
export const LOSS_STYLE = "w-fit rounded-md border border-destructive bg-destructive/10 px-3 py-1 font-bold tabular-nums text-destructive";

// The count taken of counted packaging, or of KG packaging used by count (its weight then leaves stock).
export function MaterialUseRow({ name, unit: stockUnit, measuredInKg, needed, gramsPerShopper, value, onChange, disabled }: RowInput & { unit: string; onChange: (value: MaterialUseDraft) => void; disabled: boolean }) {
  const current = value ?? emptyMaterialUse();
  const unit = measuredInKg ? "packs" : stockUnit;
  let pieces: ReturnType<typeof kgPiecesUse> | null = null;
  if (current.taken.trim() && (!measuredInKg || /^\d+$/.test(current.taken.trim()))) {
    try { pieces = measuredInKg ? kgPiecesUse({ needed, taken: current.taken, gramsPerPack: gramsPerShopper }) : { ...piecesUse(needed, current.taken), stockKg: "", lossKg: "" }; } catch { pieces = null; }
  }
  const lost = !!pieces && new Big(pieces.loss).gt(0);
  const errors = materialUseErrors({ name, measuredInKg, needed, gramsPerShopper, value: { ...current, byCount: true } });
  const weightKnown = measuredInKg && !!pieces && stockOutFor({ name, measuredInKg, needed, gramsPerShopper, value: { ...current, byCount: true } }) !== "";
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-40 font-medium">{name}</span>
        <span className="text-sm text-muted-foreground">{`Needed ${count(Number(needed))}`}</span>
        <Input aria-label={`${name} taken (${unit})`} data-needed={new Big(needed).toString()} inputMode={measuredInKg ? "numeric" : "decimal"} className="w-32" disabled={disabled}
          placeholder="Count taken" value={current.taken} onChange={(event) => onChange({ ...current, taken: event.target.value })} />
        <span className="text-sm">{unit}</span>
        {weightKnown && <span className="text-sm font-medium tabular-nums">{`Takes ${pieces!.stockKg} kg from stock`}</span>}
      </div>
      {lost && <p className={`${LOSS_STYLE} text-lg`}>{`Loss ${count(Number(pieces!.loss))} ${unit}${weightKnown ? ` · ${pieces!.lossKg} kg` : ""}`}</p>}
      {pieces && new Big(pieces.short).gt(0) && (
        <p className="text-sm text-amber-600">{`Fewer than needed. Stock takes ${count(Number(needed))} ${unit}.`}</p>
      )}
      {lost && (
        <div className="flex flex-wrap gap-3">
          <NativeSelect aria-label={`Reason for extra ${name}`} value={current.reason} disabled={disabled} onChange={(event) => onChange({ ...current, reason: event.target.value })}>
            <NativeSelectOption value="">Pick a reason</NativeSelectOption>
            {PACKING_REASONS.map((reason) => <NativeSelectOption key={reason.code} value={reason.code}>{reason.label}</NativeSelectOption>)}
          </NativeSelect>
          <Input aria-label={`Note for extra ${name}`} placeholder={current.reason === "other" ? "Note (required)" : "Note (optional)"} maxLength={500} disabled={disabled}
            value={current.note} onChange={(event) => onChange({ ...current, note: event.target.value })} className="flex-1" />
        </div>
      )}
      {errors.length > 0 && current.taken !== "" && errors.map((error) => <p key={error} className="text-sm text-destructive">{error}</p>)}
    </div>
  );
}
