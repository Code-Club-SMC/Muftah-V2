import { useState } from "react";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useEditMixingProgress } from "@/hooks/manufacturing/mixing/use-mixing-mutations";

type OutputEntry = {
  id: string;
  quantityProduced: string;
  originalQuantityProduced: string | null;
  editReason: string | null;
  createdAt: Date | string;
  createdBy?: { name: string | null } | null;
};

// Logged output entries for a mixing batch, each one correctable while the batch runs.
export function MixingOutputLog({ runId, unit, entries, canEdit }: { runId: string; unit: string; entries: OutputEntry[]; canEdit: boolean }) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const edit = useEditMixingProgress();
  if (entries.length === 0) return null;

  const save = (logId: string) =>
    edit.mutate(
      { data: { mixingRunId: runId, logId, quantityProduced: Number(value), reason } },
      { onSuccess: () => setEditingId(null) },
    );

  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium">Recorded output</p>
      <ul className="flex flex-col divide-y rounded-lg border">
        {entries.map((entry) => (
          <li key={entry.id} className="flex flex-col gap-2 p-3">
            {editingId === entry.id ? (
              <div className="flex flex-wrap items-center gap-2">
                <Input aria-label="New output amount" type="number" min="0.001" step="0.001" className="w-36" value={value} onChange={(event) => setValue(event.target.value)} />
                <span className="text-sm">{unit}</span>
                <Input aria-label="Reason for change" placeholder="Reason for change" maxLength={500} className="min-w-48 flex-1" value={reason} onChange={(event) => setReason(event.target.value)} />
                <Button size="sm" disabled={edit.isPending || !(Number(value) > 0) || !reason.trim()} onClick={() => save(entry.id)}>Save</Button>
                <Button size="sm" variant="outline" onClick={() => setEditingId(null)}>Cancel</Button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-lg font-semibold tabular-nums">{`${Number(entry.quantityProduced).toLocaleString()} ${unit}`}</span>
                <span className="text-sm text-muted-foreground">
                  {format(new Date(entry.createdAt), "d MMM, h:mm a")}
                  {entry.createdBy?.name ? ` · ${entry.createdBy.name}` : ""}
                </span>
                {entry.originalQuantityProduced && (
                  <span className="text-sm text-muted-foreground">{`Changed from ${Number(entry.originalQuantityProduced).toLocaleString()}${entry.editReason ? `: ${entry.editReason}` : ""}`}</span>
                )}
                {canEdit && (
                  <Button size="sm" variant="outline" className="ml-auto" onClick={() => { setEditingId(entry.id); setValue(Number(entry.quantityProduced).toString()); setReason(""); }}>
                    Edit
                  </Button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
