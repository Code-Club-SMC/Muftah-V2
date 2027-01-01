import { useState } from "react";
import Big from "big.js";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useFinishRollLate } from "@/hooks/manufacturing/packaging/use-batch-packing";

type Roll = { id: string; materialId: string; remainingKg: string; lastBatchId: string };

const kg = (value: string) => new Big(value).toString();

// Film rolls on the machine on this batch's floor. A roll that was used up in its last packing,
// where nobody pressed Finish roll, is marked empty here: it is finished on that packing, so its loss lands on that batch.
export function MachineFilmRolls({ mixingRunId, rolls, materials, canFinish, locked }: {
  mixingRunId: string;
  rolls: Roll[];
  materials: { id: string; name: string }[];
  canFinish: boolean;
  locked: boolean;
}) {
  const [finishing, setFinishing] = useState<Roll | null>(null);
  const finish = useFinishRollLate();
  if (rolls.length === 0) return null;
  const name = (roll: Roll) => materials.find((item) => item.id === roll.materialId)?.name ?? "Film";

  const confirm = () => {
    if (!finishing) return;
    finish.mutate({ rollId: finishing.id, mixingRunId }, {
      onSuccess: (result) => {
        toast.success(`Roll marked empty. ${kg(result.lossKg)} kg of ${name(finishing)} counted as waste in batch ${result.batchId}.`);
        setFinishing(null);
      },
      onError: (error) => toast.error(error instanceof Error ? error.message : "The roll could not be finished"),
    });
  };

  return (
    <section aria-label="Film rolls on the machine" className="flex flex-col gap-2 rounded-lg border p-4">
      <h3 className="text-sm font-medium">Rolls still on the machine</h3>
      <p className="text-sm text-muted-foreground">
        The next packing uses these rolls first. If a roll is actually empty, press Roll is empty. Its leftover then counts as waste on the batch that used it last.
      </p>
      <ul className="flex flex-col gap-2">
        {rolls.map((roll) => (
          <li key={roll.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="flex flex-col">
              <span className="font-medium">{name(roll)}</span>
              <span className="text-muted-foreground tabular-nums">{`${kg(roll.remainingKg)} kg left on it · last packed in batch ${roll.lastBatchId}`}</span>
            </span>
            {canFinish && (
              <Button type="button" variant="outline" size="sm" aria-label={`${name(roll)} roll is empty`}
                disabled={locked || new Big(roll.remainingKg).lte(0)} onClick={() => setFinishing(roll)}>
                Roll is empty
              </Button>
            )}
          </li>
        ))}
      </ul>

      <AlertDialog open={!!finishing} onOpenChange={(open) => !open && !finish.isPending && setFinishing(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Is this roll empty?</AlertDialogTitle>
            <AlertDialogDescription>
              {finishing
                ? `The system shows ${kg(finishing.remainingKg)} kg of ${name(finishing)} still on the machine. If the roll is used up, this ${kg(finishing.remainingKg)} kg counts as waste in batch ${finishing.lastBatchId}, and that batch's cost goes up. The next packing will need a new roll. This can't be undone.`
                : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={finish.isPending}>No, go back</AlertDialogCancel>
            <AlertDialogAction
              disabled={finish.isPending}
              onClick={(event) => {
                event.preventDefault();
                confirm();
              }}
            >
              {finish.isPending ? "Saving..." : "Yes, roll is empty"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
