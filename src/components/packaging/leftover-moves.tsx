import Big from "big.js";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useMoveLeftover, useUndoLeftoverMove } from "@/hooks/manufacturing/packaging/use-batch-packing";

type Leftover = {
  out: { id: string; toBatchId: string; quantity: string; reason: string; by: string; undoneBy: string | null; canUndo: boolean }[];
  in: { id: string; fromBatchId: string; quantity: string; reason: string; by: string }[];
  targets: { id: string; batchId: string; status: string }[];
};
type Batch = { id: string; bulkUnit: string; availableBulk: string; canRecord: boolean };

const plain = (value: string) => new Big(value).toString();

// Leftover moved to and received from other batches of the same formula, with undo and the move form.
export function LeftoverMoves({ batch, leftover, locked }: { batch: Batch; leftover: Leftover; locked: boolean }) {
  const [open, setOpen] = useState(false);
  const undo = useUndoLeftoverMove();
  const unit = batch.bulkUnit;
  if (!batch.canRecord && !leftover.out.length && !leftover.in.length) return null;
  return (
    <div className="flex flex-col gap-2 rounded-xl border p-4">
      {leftover.out.map((move) => (
        <div key={move.id} className="flex flex-wrap items-center gap-2 text-sm">
          <span className={move.undoneBy ? "text-muted-foreground line-through" : ""}>
            {`Moved ${plain(move.quantity)} ${unit} to Batch ${move.toBatchId} by ${move.by}: ${move.reason}`}
          </span>
          {move.undoneBy && <span className="text-sm text-muted-foreground">{`Undone by ${move.undoneBy}`}</span>}
          {batch.canRecord && move.canUndo && (
            <Button type="button" variant="link" size="sm" className="h-auto p-0" aria-label={`Undo move to Batch ${move.toBatchId}`} disabled={locked || undo.isPending}
              onClick={() => undo.mutate({ data: { moveId: move.id } }, { onSuccess: () => toast.success("Move undone.") })}>
              Undo
            </Button>
          )}
        </div>
      ))}
      {leftover.in.map((move) => (
        <p key={move.id} className="text-sm">{`Received ${plain(move.quantity)} ${unit} from Batch ${move.fromBatchId} by ${move.by}: ${move.reason}`}</p>
      ))}
      {undo.error && <p className="text-sm text-destructive">{undo.error.message}</p>}
      {batch.canRecord && !open && (
        <Button type="button" variant="outline" size="sm" className="self-start" disabled={locked || new Big(batch.availableBulk).lte(0)} onClick={() => setOpen(true)}>
          Move leftover to another batch
        </Button>
      )}
      {batch.canRecord && open && <MoveLeftoverForm batch={batch} targets={leftover.targets} onDone={() => setOpen(false)} />}
    </div>
  );
}

function MoveLeftoverForm({ batch, targets, onDone }: { batch: Batch; targets: Leftover["targets"]; onDone: () => void }) {
  const [to, setTo] = useState("");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const mutation = useMoveLeftover();
  const unit = batch.bulkUnit;
  let amount: Big | null = null;
  try { if (/^\d+(?:\.\d{1,3})?$/.test(quantity.trim())) amount = new Big(quantity.trim()); } catch { amount = null; }
  const tooMuch = !!amount && amount.gt(batch.availableBulk);
  const valid = to !== "" && !!amount && amount.gt(0) && !tooMuch && reason.trim() !== "";

  function save() {
    if (!valid || mutation.isPending) return;
    mutation.mutate(
      { data: { fromMixingRunId: batch.id, toMixingRunId: to, quantity: quantity.trim(), reason: reason.trim() } },
      { onSuccess: () => { toast.success("Leftover moved."); onDone(); } },
    );
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-background p-3">
      {targets.length === 0 ? (
        <p className="text-sm text-muted-foreground">No other batch of this formula is mixing or complete.</p>
      ) : (
        <NativeSelect aria-label="Move to batch" value={to} onChange={(event) => setTo(event.target.value)}>
          <NativeSelectOption value="">Pick a batch</NativeSelectOption>
          {targets.map((target) => (
            <NativeSelectOption key={target.id} value={target.id}>{`Batch ${target.batchId} · ${target.status === "completed" ? "complete" : "mixing"}`}</NativeSelectOption>
          ))}
        </NativeSelect>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label={`Leftover to move (${unit})`} inputMode="decimal" className="w-32" value={quantity} onChange={(event) => setQuantity(event.target.value)} />
        <span className="text-sm">{unit}</span>
        <span className="text-sm text-muted-foreground">{`${plain(batch.availableBulk)} ${unit} left to pack`}</span>
      </div>
      {tooMuch && <p className="text-sm text-destructive">{`Only ${plain(batch.availableBulk)} ${unit} is left to pack.`}</p>}
      <Input aria-label="Why is the leftover moving?" placeholder="Why is the leftover moving?" maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
      {mutation.error && <p className="text-sm text-destructive">{mutation.error.message}</p>}
      <div className="flex gap-2">
        <Button type="button" size="sm" disabled={!valid || mutation.isPending} onClick={save}>Move leftover</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}
