import { LotPicker } from "@/components/inventory/lot-picker";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { LotBalance, LotPick } from "@/lib/inventory/material-lots";
import { FilmRollsEditor, OldestLotsNote, newRollLots } from "./film-rolls-editor";
import { MaterialUseRow, emptyMaterialUse, usesRolls, type MaterialUseDraft } from "./material-use-row";
import type { OpenRoll } from "./packing-draft";

export type FormatMaterialItem = {
  materialId: string; name: string; unit: string; measuredInKg: boolean; gramsPerShopper: string | null;
  needed: string; inUse: boolean; counted: boolean; openRoll: OpenRoll | null; use: MaterialUseDraft | undefined; stockOut: string; picks: LotPick[]; lots: LotBalance[];
};

type Props = {
  items: FormatMaterialItem[]; disabled: boolean; lotsLoading: boolean; lotsError: string;
  onUse: (materialId: string, value: MaterialUseDraft) => void; onPicks: (materialId: string, picks: LotPick[]) => void;
};

// Every packaging material of one format card: film rolls, or the count taken and the price lot it came from.
// Film has no lot picker: a new roll leaves stock whole, oldest stock first.
// KG packaging can be used on a reel or by count; the operator picks which each packing and can switch back.
// By count, its weight leaves stock oldest first, and a reel on the machine stays as it is.
// Shown as soon as the format is chosen. A material with no need for these counts is shown but not saved.
export function FormatMaterials({ items, disabled, lotsLoading, lotsError, onUse, onPicks }: Props) {
  return (
    <div className="flex flex-col gap-3">
      {items.map((item) => {
        const use = item.use ?? emptyMaterialUse();
        const reel = usesRolls({ measuredInKg: item.measuredInKg, value: item.use });
        return (
        <div key={item.materialId} className="flex flex-col gap-3">
          {item.measuredInKg && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-muted-foreground">{`Use ${item.name} as`}</span>
              <div role="group" aria-label={`Use ${item.name} as`} className="flex gap-1">
                <Button type="button" size="sm" variant={reel ? "default" : "outline"} aria-pressed={reel} disabled={disabled}
                  onClick={() => onUse(item.materialId, { ...use, byCount: false })}>Reel</Button>
                <Button type="button" size="sm" variant={reel ? "outline" : "default"} aria-pressed={!reel} disabled={disabled}
                  onClick={() => onUse(item.materialId, { ...use, byCount: true })}>Count</Button>
              </div>
              {!reel && item.openRoll && <span className="text-sm text-muted-foreground">The reel on the machine stays as it is.</span>}
            </div>
          )}
          {reel ? (
            <FilmRollsEditor name={item.name} rolls={item.use?.rolls ?? []} totalPacks={Number(item.needed)} gramsPerPack={item.gramsPerShopper}
              openRoll={item.openRoll} lots={item.lots}
              disabled={disabled} onChange={(rolls) => onUse(item.materialId, { ...(item.use ?? emptyMaterialUse()), rolls })} />
          ) : (
            <div className="rounded-lg border p-3">
              <MaterialUseRow name={item.name} unit={item.unit} measuredInKg={item.measuredInKg} needed={item.needed} gramsPerShopper={item.gramsPerShopper}
                value={item.use} disabled={disabled} onChange={(value) => onUse(item.materialId, value)} />
            </div>
          )}
          {!item.inUse ? (
            item.counted ? <p className="text-sm text-muted-foreground">Not used by these counts</p> : null
          ) : reel ? null : lotsError ? (
            <p className="text-sm text-destructive">{lotsError}</p>
          ) : item.measuredInKg ? (
            lotsLoading ? <Skeleton className="h-16 w-full" /> : <OldestLotsNote lots={item.lots} picks={newRollLots(item.lots, item.stockOut)} kg={item.stockOut} />
          ) : lotsLoading ? (
            <Skeleton className="h-16 w-full" />
          ) : item.stockOut === "" ? (
            <p className="text-sm text-muted-foreground">Enter the count taken to pick lots</p>
          ) : (
            <LotPicker oldestFirst name={item.name} unit={item.unit} required={item.stockOut} lots={item.lots} value={item.picks}
              onChange={(picks) => onPicks(item.materialId, picks)} />
          )}
        </div>
        );
      })}
    </div>
  );
}
