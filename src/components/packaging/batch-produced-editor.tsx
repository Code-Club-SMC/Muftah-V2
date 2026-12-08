import Big from "big.js";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useEditBatchProduced } from "@/hooks/manufacturing/packaging/use-batch-packing";
import { MIXING_REASONS } from "@/lib/production/material-use";

type Batch = { id: string; bulkUnit: string; producedBulk: string; targetBulk: string; packedBulk: string; hasShortfallReason: boolean };

const plain = (value: string) => new Big(value).toString();

// Change a completed batch's produced amount. Above target has no limit.
// Not below what is already packed. A reason is always needed.
export function BatchProducedEditor({ batch, onDone }: { batch: Batch; onDone: () => void }) {
  const [produced, setProduced] = useState("");
  const [reason, setReason] = useState("");
  const [shortfallReason, setShortfallReason] = useState("");
  const [shortfallNote, setShortfallNote] = useState("");
  const mutation = useEditBatchProduced();
  const unit = batch.bulkUnit;
  let amount: Big | null = null;
  try { if (/^\d+(?:\.\d{1,3})?$/.test(produced.trim())) amount = new Big(produced.trim()); } catch { amount = null; }
  const belowPacked = !!amount && amount.lt(batch.packedBulk);
  const belowTarget = !!amount && amount.lt(batch.targetBulk);
  const needsShortfall = belowTarget && !batch.hasShortfallReason;
  const valid = !!amount && amount.gt(0) && !amount.eq(batch.producedBulk) && !belowPacked && reason.trim() !== "" &&
    (!needsShortfall || (shortfallReason !== "" && (shortfallReason !== "other" || shortfallNote.trim() !== "")));

  function save() {
    if (!valid || mutation.isPending) return;
    mutation.mutate(
      { data: { mixingRunId: batch.id, produced: produced.trim(), reason: reason.trim(),
        ...(belowTarget && shortfallReason ? { shortfallReason: shortfallReason as (typeof MIXING_REASONS)[number]["code"], ...(shortfallNote.trim() ? { shortfallNote: shortfallNote.trim() } : {}) } : {}) } },
      { onSuccess: () => { toast.success("Batch produced updated."); onDone(); } },
    );
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-background p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label={`New batch produced (${unit})`} inputMode="decimal" className="w-32" placeholder={plain(batch.producedBulk)}
          value={produced} onChange={(event) => setProduced(event.target.value)} />
        <span className="text-sm">{unit}</span>
        <span className="text-sm text-muted-foreground">{`Target ${plain(batch.targetBulk)} ${unit}`}</span>
      </div>
      {belowPacked && <p className="text-sm text-destructive">{`${plain(batch.packedBulk)} ${unit} is already packed. Enter ${plain(batch.packedBulk)} ${unit} or more.`}</p>}
      <Input aria-label="Why is it changing?" placeholder="Why is it changing?" maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
      {needsShortfall && (
        <div className="flex flex-wrap gap-2">
          <NativeSelect aria-label="Reason for below target" value={shortfallReason} onChange={(event) => setShortfallReason(event.target.value)}>
            <NativeSelectOption value="">Pick a reason for below target</NativeSelectOption>
            {MIXING_REASONS.map((item) => <NativeSelectOption key={item.code} value={item.code}>{item.label}</NativeSelectOption>)}
          </NativeSelect>
          <Input aria-label="Note for below target" placeholder={shortfallReason === "other" ? "Note (required)" : "Note (optional)"} maxLength={500}
            className="flex-1" value={shortfallNote} onChange={(event) => setShortfallNote(event.target.value)} />
        </div>
      )}
      {mutation.error && <p className="text-sm text-destructive">{mutation.error.message}</p>}
      <div className="flex gap-2">
        <Button type="button" size="sm" disabled={!valid || mutation.isPending} onClick={save}>Save batch produced</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}
