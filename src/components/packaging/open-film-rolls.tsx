import { useState } from "react";
import Big from "big.js";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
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
import { useOpenFilmRolls, useReturnFilmRoll } from "@/hooks/manufacturing/packaging/use-batch-packing";
import { useViewerAccess } from "@/hooks/use-viewer-access";
import { formatPKRPrecise } from "@/lib/currency-format";
import { hasPermission } from "@/lib/rbac";

const kg = (value: string) => new Big(value).toString();
const day = (value: Date | string) => new Intl.DateTimeFormat("en-PK", { dateStyle: "medium", timeZone: "Asia/Karachi" }).format(new Date(value));

type Roll = NonNullable<ReturnType<typeof useOpenFilmRolls>["data"]>[number];

// Rolls on the machine that the next packing of that film will continue. A manager can return one to stock.
export function OpenFilmRolls() {
  const query = useOpenFilmRolls();
  const { data: viewerAccess } = useViewerAccess();
  const canReturn = !!viewerAccess && hasPermission(viewerAccess.permissions, "manufacturing.run.manage");
  const [returning, setReturning] = useState<Roll | null>(null);
  const returnRoll = useReturnFilmRoll();
  if (query.isError || !query.data) return null;

  const confirm = () => {
    if (!returning) return;
    returnRoll.mutate(returning.id, {
      onSuccess: (result) => {
        toast.success(`${kg(result.returnedKg)} kg of ${returning.film} is back in stock`);
        setReturning(null);
      },
      onError: (error) => toast.error(error instanceof Error ? error.message : "The roll could not be returned"),
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Film rolls on the machine</CardTitle>
        <CardDescription>The next packing of each film continues its roll.</CardDescription>
      </CardHeader>
      <CardContent>
        {query.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">No film roll is open.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Film</TableHead>
                <TableHead>Floor</TableHead>
                <TableHead>Left</TableHead>
                <TableHead>Put on in batch</TableHead>
                <TableHead>On since</TableHead>
                {canReturn && <TableHead className="sr-only">Actions</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.data.map((roll) => (
                <TableRow key={roll.id}>
                  <TableCell>{roll.film}</TableCell>
                  <TableCell>{roll.floor}</TableCell>
                  <TableCell className="tabular-nums">{`${kg(roll.remainingKg)} of ${kg(roll.weightKg)} kg left`}</TableCell>
                  <TableCell>{roll.batchId}</TableCell>
                  <TableCell>{day(roll.openedAt)}</TableCell>
                  {canReturn && (
                    <TableCell className="text-right">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={new Big(roll.remainingKg).lte(0)}
                        onClick={() => setReturning(roll)}
                      >
                        Return to stock
                      </Button>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>

      <AlertDialog open={!!returning} onOpenChange={(open) => !open && !returnRoll.isPending && setReturning(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Return this roll to stock?</AlertDialogTitle>
            <AlertDialogDescription>
              {returning
                ? `${kg(returning.remainingKg)} kg of ${returning.film} goes back to stock on ${returning.floor}, worth ${formatPKRPrecise(new Big(returning.totalCost).minus(returning.costCharged).toString())}. The roll comes off the machine, so the next packing of this film starts a new roll. This can't be undone.`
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
    </Card>
  );
}
