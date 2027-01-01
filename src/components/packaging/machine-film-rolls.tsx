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
// where nobody pressed Finish roll, is finished there so its loss lands on that batch.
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
        toast.success(`${name(finishing)} roll finished on batch ${result.batchId}. ${kg(result.lossKg)} kg recorded as loss there.`);
        setFinishing(null);
      },
      onError: (error) => toast.error(error instanceof Error ? error.message : "The roll could not be finished"),
    });
  };

  return (
    <section aria-label="Film rolls on the machine" className="flex flex-col gap-2 rounded-lg border p-4">
      <h3 className="text-sm font-medium">Film rolls on the machine</h3>
      <p className="text-sm text-muted-foreground">
        The next packing of each film continues its roll. If a roll was used up but Finish roll was not pressed, finish it on its last batch.
      </p>
      <ul className="flex flex-col gap-2">
        {rolls.map((roll) => (
          <li key={roll.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>
              <span className="font-medium">{name(roll)}</span>
              <span className="text-muted-foreground tabular-nums">{` · ${kg(roll.remainingKg)} kg left · last used in ${roll.lastBatchId}`}</span>
            </span>
            {canFinish && (
              <Button type="button" variant="outline" size="sm" aria-label={`Finish ${name(roll)} roll on batch ${roll.lastBatchId}`}
                disabled={locked || new Big(roll.remainingKg).lte(0)} onClick={() => setFinishing(roll)}>
                {`Used up in ${roll.lastBatchId}`}
              </Button>
            )}
          </li>
        ))}
      </ul>

      <AlertDialog open={!!finishing} onOpenChange={(open) => !open && !finish.isPending && setFinishing(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Finish this roll on its last batch?</AlertDialogTitle>
            <AlertDialogDescription>
              {finishing
                ? `The ${name(finishing)} roll is finished on batch ${finishing.lastBatchId}'s last packing. Its ${kg(finishing.remainingKg)} kg left is recorded there as loss, and that batch's pack cost goes up by the roll's cost not yet charged. The next packing of this film starts a new roll. This can't be undone.`
                : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={finish.isPending}>Go back</AlertDialogCancel>
            <AlertDialogAction
              disabled={finish.isPending}
              onClick={(event) => {
                event.preventDefault();
                confirm();
              }}
            >
              {finish.isPending ? "Finishing..." : "Finish roll"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
