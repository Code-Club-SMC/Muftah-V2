import Big from "big.js";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { PACKING_REASONS, checkTakenPieces, piecesUse } from "@/lib/production/material-use";
import { filmRollUse } from "@/lib/production/film-rolls";
import { effectiveRolls, rollsInput, type FilmRollDraft } from "./packing-draft";

export type MaterialUseDraft = { taken: string; reason: string; note: string; rolls: FilmRollDraft[] };
export const emptyMaterialUse = (): MaterialUseDraft => ({ taken: "", reason: "", note: "", rolls: [] });
type RowInput = { name: string; measuredInKg: boolean; needed: string; gramsPerShopper: string | null; value: MaterialUseDraft | undefined; openRoll?: { id: string; remainingKg: string } | null };

const count = (value: number) => value.toLocaleString("en-US");

function filmFor(input: RowInput) {
  return filmRollUse({ name: input.name, rolls: rollsInput(effectiveRolls(input.value?.rolls ?? [], input.openRoll ?? null)), totalPacks: Number(input.needed), gramsPerPack: input.gramsPerShopper });
}

// What leaves stock: for film, the new rolls put on (whole); for counted packaging, the larger of taken
// and needed, which the lot picks must add up to. Blank until the operator has typed enough to know.
export function stockOutFor(input: RowInput) {
  try {
    if (input.measuredInKg) return new Big(filmFor(input).newStockKg).toString();
    if (!input.value?.taken.trim()) return "";
    return new Big(piecesUse(input.needed, input.value.taken).fromStock).toString();
  } catch {
    return "";
  }
}

export function materialUseErrors(input: RowInput) {
  if (input.measuredInKg) {
    try { filmFor(input); return []; }
    catch (caught) { return [caught instanceof Error ? caught.message : `${input.name}: check the rolls`]; }
  }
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

export function MaterialUseRow({ name, unit, measuredInKg, needed, gramsPerShopper, value, onChange, disabled }: RowInput & { unit: string; onChange: (value: MaterialUseDraft) => void; disabled: boolean }) {
  const current = value ?? emptyMaterialUse();
  let pieces: ReturnType<typeof piecesUse> | null = null;
  if (!measuredInKg && current.taken.trim()) { try { pieces = piecesUse(needed, current.taken); } catch { pieces = null; } }
  const lost = !!pieces && new Big(pieces.loss).gt(0);
  const errors = measuredInKg ? [] : materialUseErrors({ name, measuredInKg, needed, gramsPerShopper, value });
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-40 font-medium">{name}</span>
        {!measuredInKg && (
          <>
            <span className="text-sm text-muted-foreground">{`Needed ${count(Number(needed))}`}</span>
            <Input aria-label={`${name} taken (${unit})`} data-needed={new Big(needed).toString()} inputMode="decimal" className="w-32" disabled={disabled}
              placeholder="Count taken" value={current.taken} onChange={(event) => onChange({ ...current, taken: event.target.value })} />
            <span className="text-sm">{unit}</span>
          </>
        )}
      </div>
      {lost && <p className={`${LOSS_STYLE} text-lg`}>{`Loss ${count(Number(pieces!.loss))} ${unit}`}</p>}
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
