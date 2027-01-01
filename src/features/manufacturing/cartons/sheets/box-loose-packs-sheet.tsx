import { useEffect, useState } from "react";
import { PackagePlus, Loader2 } from "lucide-react";
import { ResponsiveSheet } from "@/components/custom/responsive-sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { planBoxing } from "@/lib/cartons/box-loose-packs";
import { useBoxLoosePacks, useLoosePacksOverview } from "../hooks/use-carton-mutations";

type Props = { open: boolean; onOpenChange: (open: boolean) => void; recipeId: string };

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

// Puts loose packs on a floor into cartons: part-filled cartons first, then new ones.
export function BoxLoosePacksSheet({ open, onOpenChange, recipeId }: Props) {
  const overview = useLoosePacksOverview(recipeId, open);
  const mutation = useBoxLoosePacks();
  const [warehouseId, setWarehouseId] = useState("");
  const [packs, setPacks] = useState("");
  const floors = overview.data?.floors ?? [];
  const capacity = overview.data?.capacity ?? 0;

  useEffect(() => {
    if (!floors.some((floor) => floor.warehouseId === warehouseId)) setWarehouseId(floors[0]?.warehouseId ?? "");
  }, [floors, warehouseId]);

  const floor = floors.find((item) => item.warehouseId === warehouseId);
  const count = /^\d+$/.test(packs.trim()) ? Number(packs) : 0;
  const plan = floor && count > 0 ? planBoxing(count, capacity, floor.partial) : null;
  const room = floor ? floor.partial.reduce((sum, carton) => sum + capacity - carton.currentPacks, 0) : 0;
  let error = "";
  if (packs.trim() && count <= 0) error = "Enter a whole number of packs.";
  else if (floor && count > floor.loose) error = `Only ${plural(floor.loose, "loose pack")} on this floor.`;
  else if (plan && floor && plan.newCartons.length > floor.emptyCartons)
    error = `This needs ${plural(plan.newCartons.length, "empty carton")}, but only ${floor.emptyCartons} are in stock on this floor.`;

  const submit = () => {
    if (!floor || !plan || error) return;
    mutation.mutate({ recipeId, warehouseId: floor.warehouseId, packs: count }, {
      onSuccess: () => { setPacks(""); onOpenChange(false); },
    });
  };

  return (
    <ResponsiveSheet title="Pack loose packs into cartons" description="Part-filled cartons are filled first, then new cartons are started." icon={PackagePlus} open={open} onOpenChange={onOpenChange} isDirty={packs !== ""}>
      <div className="flex flex-col gap-6 py-6">
        {overview.isLoading && <p className="text-sm text-muted-foreground">Loading loose packs…</p>}
        {overview.data && capacity === 0 && <p className="text-sm text-muted-foreground">This product is not packed in cartons.</p>}
        {overview.data && capacity > 0 && floors.length === 0 && <p className="text-sm text-muted-foreground">There are no loose packs of this product on any floor.</p>}
        {floors.length > 0 && (
          <>
            {floors.length > 1 && (
              <div className="flex flex-col gap-2">
                <Label htmlFor="box-floor">Floor</Label>
                <NativeSelect id="box-floor" value={warehouseId} onChange={(event) => setWarehouseId(event.target.value)}>
                  {floors.map((item) => (
                    <NativeSelectOption key={item.warehouseId} value={item.warehouseId}>{`${item.floor} · ${plural(item.loose, "loose pack")}`}</NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
            )}
            {floor && (
              <dl className="grid grid-cols-3 gap-3 rounded-lg border bg-muted/30 p-4 text-sm">
                <div><dt className="text-muted-foreground">Loose packs</dt><dd className="text-lg font-semibold tabular-nums">{floor.loose}</dd></div>
                <div><dt className="text-muted-foreground">Room in part-filled cartons</dt><dd className="text-lg font-semibold tabular-nums">{room}</dd></div>
                <div><dt className="text-muted-foreground">{`Empty cartons in stock`}</dt><dd className="text-lg font-semibold tabular-nums">{floor.emptyCartons}</dd></div>
              </dl>
            )}
            <div className="flex flex-col gap-2">
              <Label htmlFor="box-packs">Packs to put in cartons</Label>
              <Input id="box-packs" inputMode="numeric" className="h-12 text-lg" placeholder={`Up to ${floor?.loose ?? 0}`} value={packs} onChange={(event) => setPacks(event.target.value)} />
              <p className="text-xs text-muted-foreground">{`${capacity} packs fit in one carton. A carton does not have to be full.`}</p>
            </div>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            {plan && !error && (
              <ul className="flex flex-col gap-1 rounded-lg border p-4 text-sm">
                {plan.fills.length > 0 && (
                  <li>{`Tops up ${plural(plan.fills.length, "part-filled carton")}: ${plan.fills.map((fill) => `+${fill.add}`).join(", ")} packs.`}</li>
                )}
                {plan.newCartons.length > 0 && (
                  <li>{`Starts ${plural(plan.newCartons.length, "new carton")}: ${plan.newCartons.map((n) => `${n}/${capacity}`).join(", ")}.`}</li>
                )}
                <li className="text-muted-foreground">
                  {plan.newCartons.length > 0
                    ? `Uses ${plural(plan.newCartons.length, "empty carton")} from stock. ${plan.newCartons.length === 1 ? "Its" : "Their"} cost is added to this product's stock value.`
                    : "No new carton is used, so there is no extra cost."}
                </li>
              </ul>
            )}
            <Button size="lg" className="h-12" disabled={!plan || !!error || mutation.isPending} onClick={submit}>
              {mutation.isPending ? <><Loader2 className="mr-2 size-4 animate-spin" />Packing…</> : count > 0 ? `Put ${plural(count, "pack")} in cartons` : "Put packs in cartons"}
            </Button>
          </>
        )}
      </div>
    </ResponsiveSheet>
  );
}
