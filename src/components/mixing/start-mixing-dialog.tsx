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

// An ingredient's formula amount for the chosen batch size, always scaled from the formula so no rounding builds up.
export function scaledAmount(formulaQuantity: string, formulaBatchSize: string, batchSize: string | null) {
  if (batchSize === null || !new Big(formulaBatchSize).gt(0)) return new Big(formulaQuantity).toString();
  return new Big(formulaQuantity).times(batchSize).div(formulaBatchSize).round(3, Big.roundHalfUp).toString();
}

export function StartMixingDialogBody({ materials, lots, formulaBatchSize, bulkUnit, pending, onStart }: { materials: Requirement[]; lots: Record<string, LotBalance[]>; formulaBatchSize: string; bulkUnit: string; pending: boolean; onStart: (picks: MaterialLotPicks[], targetBulkQuantity: string) => void }) {
  const [picks, setPicks] = useState<Record<string, LotPick[]>>({});
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [typedBatch, setTypedBatch] = useState(String(Number(formulaBatchSize)));
  const batchSize = usableAmount(typedBatch);
  // A typed amount wins; otherwise the formula amount scaled to the batch size.
  const amountOf = (item: Requirement) => amounts[item.chemicalId] ?? scaledAmount(item.quantity, formulaBatchSize, batchSize);
  // A one-off ingredient change moves the target by the same amount: 1 kg short means 1 kg less output.
  let targetYield: Big | null = batchSize === null ? null : new Big(batchSize);
  for (const item of materials) {
    if (targetYield === null || amounts[item.chemicalId] === undefined) continue;
    const amount = usableAmount(amounts[item.chemicalId]);
    targetYield = amount === null ? null : targetYield.plus(amount).minus(scaledAmount(item.quantity, formulaBatchSize, batchSize));
  }
  const target = targetYield !== null && targetYield.gt(0) ? targetYield.toFixed(3) : null;
  const ready = target !== null && materials.every((item) => {
    const amount = usableAmount(amountOf(item));
    return amount !== null && lotPicksValid(amount, picks[item.chemicalId] ?? [], lots[item.chemicalId] ?? [], item.name, item.unit, true);
  });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1 rounded-lg border p-3">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="start-batch-size" className="text-sm font-medium">{`Batch size (${bulkUnit})`}</label>
          <Input id="start-batch-size" type="number" inputMode="decimal" step="0.001" min="0" className="w-32" value={typedBatch}
            onChange={(event) => { setTypedBatch(event.target.value); setAmounts({}); }} />
        </div>
        <p className="text-xs text-muted-foreground">{`Formula: ${Number(formulaBatchSize)} ${bulkUnit}. Changing it scales every ingredient. Changing one ingredient moves the target yield by the same amount.`}</p>
        {batchSize === null
          ? <p className="text-sm text-destructive">Enter a batch size above zero with up to 3 decimals</p>
          : target === null
            ? <p className="text-sm text-destructive">Target yield must be above zero. Check the ingredient amounts.</p>
            : <p className="text-sm font-medium">{`Target yield: ${new Big(target).toString()} ${bulkUnit}`}</p>}
      </div>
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
            <p className="text-xs text-muted-foreground">{batchSize !== null && !new Big(batchSize).eq(formulaBatchSize)
              ? `Formula: ${Number(item.quantity)} ${item.unit} for ${Number(formulaBatchSize)} ${bulkUnit}, ${scaledAmount(item.quantity, formulaBatchSize, batchSize)} ${item.unit} for this batch`
              : `Formula: ${Number(item.quantity)} ${item.unit}`}</p>
            {amount === null
              ? <p className="text-sm text-destructive">{`${item.name}: enter an amount above zero with up to 3 decimals`}</p>
              : <LotPicker oldestFirst name={item.name} unit={item.unit} required={amount} lots={lots[item.chemicalId] ?? []}
                  value={picks[item.chemicalId] ?? []} onChange={(next) => setPicks((current) => ({ ...current, [item.chemicalId]: next }))} />}
          </div>
        );
      })}
      <Button disabled={!ready || pending} onClick={() => target !== null && onStart(materials.map((item) => ({ materialId: item.chemicalId, picks: (picks[item.chemicalId] ?? []).filter((pick) => pick.quantity !== "") })), target)}>
        {pending ? "Starting..." : "Start Mixing Batch"}
      </Button>
    </div>
  );
}

export function StartMixingDialog({ runId, open, onOpenChange, pending, onStart }: { runId: string; open: boolean; onOpenChange: (open: boolean) => void; pending: boolean; onStart: (picks: MaterialLotPicks[], targetBulkQuantity: string) => void }) {
  const requirements = useQuery({ queryKey: ["mixing-start-requirements", runId], queryFn: () => getMixingStartRequirementsFn({ data: { mixingRunId: runId } }), enabled: open });
  const lots = useMaterialLots(requirements.data?.warehouseId, "chemical", requirements.data?.materials.map((item) => item.chemicalId) ?? []);
  const error = requirements.error ?? lots.error;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Pick lots to start</DialogTitle>
          <DialogDescription>Set the batch size to scale every ingredient, or change one ingredient on its own. Stock is taken from the oldest lot first, and lots must add up to each amount.</DialogDescription>
        </DialogHeader>
        {error
          ? <p className="text-sm text-destructive">{error.message}</p>
          : !requirements.data || !lots.data
            ? <Skeleton className="h-40 w-full" />
            : <StartMixingDialogBody materials={requirements.data.materials} lots={lots.data} formulaBatchSize={requirements.data.formulaBatchSize} bulkUnit={requirements.data.bulkUnit} pending={pending} onStart={onStart} />}
      </DialogContent>
    </Dialog>
  );
}
