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
import { useReturnFilmRoll } from "@/hooks/manufacturing/packaging/use-batch-packing";
import { formatPKRPrecise } from "@/lib/currency-format";

type Roll = { id: string; materialId: string; remainingKg: string; batchId: string; totalCost: string | null; costCharged: string | null };

const kg = (value: string) => new Big(value).toString();

// Film rolls on the machine on this batch's floor. A roll not to be continued can go back to stock from here.
export function MachineFilmRolls({ mixingRunId, rolls, materials, canReturn, locked }: {
  mixingRunId: string;
  rolls: Roll[];
  materials: { id: string; name: string }[];
  canReturn: boolean;
  locked: boolean;
}) {
  const [returning, setReturning] = useState<Roll | null>(null);
  const returnRoll = useReturnFilmRoll();
  if (rolls.length === 0) return null;
  const name = (roll: Roll) => materials.find((item) => item.id === roll.materialId)?.name ?? "Film";

  const confirm = () => {
    if (!returning) return;
    returnRoll.mutate({ rollId: returning.id, mixingRunId }, {
      onSuccess: (result) => {
        toast.success(`${kg(result.returnedKg)} kg of ${name(returning)} is back in stock`);
        setReturning(null);
      },
      onError: (error) => toast.error(error instanceof Error ? error.message : "The roll could not be returned"),
    });
  };
  const worth = returning?.totalCost != null && returning.costCharged != null
    ? `, worth ${formatPKRPrecise(new Big(returning.totalCost).minus(returning.costCharged).toString())}`
    : "";

  return (
    <section aria-label="Film rolls on the machine" className="flex flex-col gap-2 rounded-lg border p-4">
      <h3 className="text-sm font-medium">Film rolls on the machine</h3>
      <ul className="flex flex-col gap-2">
        {rolls.map((roll) => (
          <li key={roll.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>
              <span className="font-medium">{name(roll)}</span>
              <span className="text-muted-foreground tabular-nums">{` · ${kg(roll.remainingKg)} kg left · from ${roll.batchId}`}</span>
            </span>
            {canReturn && (
              <Button type="button" variant="outline" size="sm" aria-label={`Return ${name(roll)} roll to stock`}
                disabled={locked || new Big(roll.remainingKg).lte(0)} onClick={() => setReturning(roll)}>
                Return to stock
              </Button>
            )}
          </li>
        ))}
      </ul>

      <AlertDialog open={!!returning} onOpenChange={(open) => !open && !returnRoll.isPending && setReturning(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Return this roll to stock?</AlertDialogTitle>
            <AlertDialogDescription>
              {returning
                ? `${kg(returning.remainingKg)} kg of ${name(returning)} goes back to stock${worth}. The roll comes off the machine, so the next packing of this film starts a new roll. This can't be undone.`
                : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={returnRoll.isPending}>Go back</AlertDialogCancel>
            <AlertDialogAction
              disabled={returnRoll.isPending}
              onClick={(event) => {
                event.preventDefault();
                confirm();
              }}
            >
              {returnRoll.isPending ? "Returning..." : "Return to stock"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
