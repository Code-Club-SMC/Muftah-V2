import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { deleteDistributorFn } from "@/server-functions/sales/delete-distributor-fn";
import { salesPeopleKeys } from "@/hooks/sales/use-sales-people";

/** Delete a distributor with no trading history, after a reason is given. */
export function DeleteDistributorDialog({ customer }: { customer: { id: string; name: string } }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");

  const remove = useMutation({
    mutationFn: deleteDistributorFn,
    onSuccess: ({ name }) => {
      qc.invalidateQueries({ queryKey: salesPeopleKeys.all });
      toast.success(`${name} deleted`);
      setOpen(false);
      navigate({ to: "/sales/people", search: { tab: "distributors" } as any });
    },
  });

  const reasonOk = reason.trim().length >= 3;
  const error = remove.error instanceof Error ? remove.error.message : null;

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="text-destructive hover:text-destructive"
        onClick={() => {
          setReason("");
          remove.reset();
          setOpen(true);
        }}
      >
        <Trash2 className="size-4 mr-1.5" />
        Delete
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete {customer.name}?</DialogTitle>
            <DialogDescription>
              This can't be undone. Only a distributor with no invoices, payments, returns, slips, store
              credit or refunds can be deleted. Their saved rates are removed too.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (reasonOk) remove.mutate({ data: { id: customer.id, reason: reason.trim() } });
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="delete-distributor-reason">Reason</Label>
              <Textarea
                id="delete-distributor-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="e.g. Added twice by mistake"
                rows={3}
              />
              <p className="text-xs text-muted-foreground">Saved in the activity log with your name.</p>
            </div>
            {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="destructive" disabled={!reasonOk || remove.isPending}>
                {remove.isPending ? "Deleting..." : "Delete distributor"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
