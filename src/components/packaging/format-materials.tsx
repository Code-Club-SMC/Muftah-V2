import { LotPicker } from "@/components/inventory/lot-picker";
import { Skeleton } from "@/components/ui/skeleton";
import type { LotBalance, LotPick } from "@/lib/inventory/material-lots";
import { FilmRollsEditor } from "./film-rolls-editor";
import { MaterialUseRow, emptyMaterialUse, type MaterialUseDraft } from "./material-use-row";

export type FormatMaterialItem = {
  materialId: string; name: string; unit: string; measuredInKg: boolean; gramsPerShopper: string | null;
  needed: string; inUse: boolean; counted: boolean; use: MaterialUseDraft | undefined; stockOut: string; picks: LotPick[]; lots: LotBalance[];
};

type Props = {
  items: FormatMaterialItem[]; disabled: boolean; lotsLoading: boolean; lotsError: string;
  onUse: (materialId: string, value: MaterialUseDraft) => void; onPicks: (materialId: string, picks: LotPick[]) => void;
};

// Every packaging material of one format card: film rolls or the count taken, then the price lot it came from.
// Shown as soon as the format is chosen. A material with no need for these counts is shown but not saved.
export function FormatMaterials({ items, disabled, lotsLoading, lotsError, onUse, onPicks }: Props) {
  return (
    <div className="flex flex-col gap-3">
      {items.map((item) => (
        <div key={item.materialId} className="flex flex-col gap-3">
          {item.measuredInKg ? (
            <FilmRollsEditor name={item.name} rolls={item.use?.rolls ?? []} totalPacks={Number(item.needed)} gramsPerPack={item.gramsPerShopper}
              disabled={disabled} onChange={(rolls) => onUse(item.materialId, { ...(item.use ?? emptyMaterialUse()), rolls })} />
          ) : (
            <div className="rounded-lg border p-3">
              <MaterialUseRow name={item.name} unit={item.unit} measuredInKg={false} needed={item.needed} gramsPerShopper={item.gramsPerShopper}
                value={item.use} disabled={disabled} onChange={(value) => onUse(item.materialId, value)} />
            </div>
          )}
          {!item.inUse ? (
            item.counted ? <p className="text-sm text-muted-foreground">Not used by these counts</p> : null
          ) : lotsError ? (
            <p className="text-sm text-destructive">{lotsError}</p>
          ) : lotsLoading ? (
            <Skeleton className="h-16 w-full" />
          ) : item.stockOut === "" ? (
            <p className="text-sm text-muted-foreground">{item.measuredInKg ? "Add the roll weight to pick lots" : "Enter the count taken to pick lots"}</p>
          ) : (
            <LotPicker oldestFirst name={item.name} unit={item.unit} required={item.stockOut} lots={item.lots} value={item.picks}
              onChange={(picks) => onPicks(item.materialId, picks)} />
          )}
        </div>
      ))}
    </div>
  );
}
