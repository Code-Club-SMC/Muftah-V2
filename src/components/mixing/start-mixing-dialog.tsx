import Big from "big.js";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { LotPicker, lotPicksValid } from "@/components/inventory/lot-picker";
import { useMaterialLots } from "@/hooks/stock/use-material-lots";
import { lotQuantity, type LotBalance, type LotPick, type MaterialLotPicks } from "@/lib/inventory/material-lots";
import { getMixingStartRequirementsFn } from "@/server-functions/manufacturing/mixing/get-mixing-start-requirements-fn";

type Requirement = { chemicalId: string; name: string; unit: string; quantity: string };

// An amount the operator typed, as a lot-picker requirement, or null when it is not a usable amount.
function usableAmount(value: string) {
  try {
    const amount = new Big(lotQuantity(value));
    return amount.gt(0) ? amount.toFixed(3) : null;
  } catch {
    return null;
  }
}

export function StartMixingDialogBody({ materials, lots, pending, onStart }: { materials: Requirement[]; lots: Record<string, LotBalance[]>; pending: boolean; onStart: (picks: MaterialLotPicks[]) => void }) {
  const [picks, setPicks] = useState<Record<string, LotPick[]>>({});
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const amountOf = (item: Requirement) => amounts[item.chemicalId] ?? String(Number(item.quantity));
  const ready = materials.every((item) => {
    const amount = usableAmount(amountOf(item));
    return amount !== null && lotPicksValid(amount, picks[item.chemicalId] ?? [], lots[item.chemicalId] ?? [], item.name, item.unit, true);
  });
  return (
    <div className="flex flex-col gap-4">
      {materials.map((item) => {
        const typed = amountOf(item);
        const amount = usableAmount(typed);
        const inputId = `amount-${item.chemicalId}`;
        return (
          <div key={item.chemicalId} className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-3">
              <label htmlFor={inputId} className="text-sm font-medium">{`${item.name} amount (${item.unit})`}</label>
              <Input id={inputId} type="number" inputMode="decimal" step="0.001" min="0" className="w-32" value={typed}
                onChange={(event) => setAmounts((current) => ({ ...current, [item.chemicalId]: event.target.value }))} />
            </div>
            <p className="text-xs text-muted-foreground">{`Formula: ${Number(item.quantity)} ${item.unit}`}</p>
            {amount === null
              ? <p className="text-sm text-destructive">{`${item.name}: enter an amount above zero with up to 3 decimals`}</p>
              : <LotPicker oldestFirst name={item.name} unit={item.unit} required={amount} lots={lots[item.chemicalId] ?? []}
                  value={picks[item.chemicalId] ?? []} onChange={(next) => setPicks((current) => ({ ...current, [item.chemicalId]: next }))} />}
          </div>
        );
      })}
      <Button disabled={!ready || pending} onClick={() => onStart(materials.map((item) => ({ materialId: item.chemicalId, picks: (picks[item.chemicalId] ?? []).filter((pick) => pick.quantity !== "") })))}>
        {pending ? "Starting..." : "Start Mixing Batch"}
      </Button>
    </div>
  );
}

export function StartMixingDialog({ runId, open, onOpenChange, pending, onStart }: { runId: string; open: boolean; onOpenChange: (open: boolean) => void; pending: boolean; onStart: (picks: MaterialLotPicks[]) => void }) {
  const requirements = useQuery({ queryKey: ["mixing-start-requirements", runId], queryFn: () => getMixingStartRequirementsFn({ data: { mixingRunId: runId } }), enabled: open });
  const lots = useMaterialLots(requirements.data?.warehouseId, "chemical", requirements.data?.materials.map((item) => item.chemicalId) ?? []);
  const error = requirements.error ?? lots.error;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Pick lots to start</DialogTitle>
          <DialogDescription>Stock is taken from the oldest lot first. Each amount starts at the formula amount and can be changed. Lots must add up to it.</DialogDescription>
        </DialogHeader>
        {error
          ? <p className="text-sm text-destructive">{error.message}</p>
          : !requirements.data || !lots.data
            ? <Skeleton className="h-40 w-full" />
            : <StartMixingDialogBody materials={requirements.data.materials} lots={lots.data} pending={pending} onStart={onStart} />}
      </DialogContent>
    </Dialog>
  );
}
