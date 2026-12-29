import { useState } from "react";
import { format } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import {
  type WaitingLedgerAdjustment,
  useApproveLedgerAdjustment,
  useRejectLedgerAdjustment,
  useWaitingLedgerAdjustments,
} from "@/hooks/sales/use-ledger-adjustments";
import { useViewerAccess } from "@/hooks/use-viewer-access";
import { formatPKRPrecise } from "@/lib/currency-format";

/** Same rule as the server: nobody approves what they recorded or last edited, except a super admin. */
export function isOwnAdjustment(
  adjustment: Pick<WaitingLedgerAdjustment, "recordedById" | "lastEditedById">,
  viewer: { id: string; isSuperAdmin: boolean },
) {
  if (viewer.isSuperAdmin) return false;
  return adjustment.recordedById === viewer.id || adjustment.lastEditedById === viewer.id;
}

/** Distributor ledger adjustments waiting for approval, on the Income Approvals page. */
export function LedgerAdjustmentApprovalsCard() {
  const { data = [], isPending, isError } = useWaitingLedgerAdjustments();
  const approve = useApproveLedgerAdjustment();
  const reject = useRejectLedgerAdjustment();
  const [rejecting, setRejecting] = useState<WaitingLedgerAdjustment | null>(null);
  const [reason, setReason] = useState("");
  const { data: viewerAccess } = useViewerAccess();
  const viewer = {
    id: viewerAccess?.user.id ?? "",
    isSuperAdmin: viewerAccess?.permissions.includes("*") ?? false,
  };

  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle>Ledger adjustments</CardTitle>
        <CardDescription>
          Manual debits and credits on distributor ledgers. They change no balance until approved.
        </CardDescription>
        <CardAction>
          <Badge variant="secondary">{data.length} waiting</Badge>
        </CardAction>
      </CardHeader>
      <CardContent>
        {isPending ? (
          <div className="flex min-h-32 items-center justify-center gap-2 text-muted-foreground">
            <Spinner />
            Loading...
          </div>
        ) : isError ? (
          <p className="text-sm text-muted-foreground">Could not load. Refresh to try again.</p>
        ) : data.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Nothing waiting.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Adjustment</TableHead>
                <TableHead>Distributor</TableHead>
                <TableHead>Recorded</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.map((adjustment) => (
                <TableRow key={adjustment.id}>
                  <TableCell className="whitespace-normal">
                    <div className="flex flex-col gap-1">
                      <span className="font-mono font-medium">{adjustment.number}</span>
                      <Badge variant="outline" className="w-fit text-[10px]">
                        {adjustment.direction === "debit" ? "Debit, owes more" : "Credit, owes less"}
                      </Badge>
                      <span className="max-w-72 text-xs text-muted-foreground">{adjustment.reason}</span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col gap-1 text-sm">
                      <span>{adjustment.customer?.name ?? "—"}</span>
                      {adjustment.customer?.accountNumber != null ? (
                        <span className="text-xs text-muted-foreground">Account No {adjustment.customer.accountNumber}</span>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col gap-1 text-xs">
                      <span>Dated {format(new Date(`${adjustment.adjustmentDate}T00:00:00`), "dd MMM yyyy")}</span>
                      <span className="text-muted-foreground">by {adjustment.recordedBy?.name ?? "Unknown"}</span>
                    </div>
                  </TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">
                    {formatPKRPrecise(adjustment.amount)}
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-2">
                      {isOwnAdjustment(adjustment, viewer) ? (
                        <span className="text-xs text-muted-foreground" title="Someone else must approve it">
                          You recorded this
                        </span>
                      ) : (
                        <>
                          <Button
                            size="sm"
                            disabled={approve.isPending}
                            onClick={() => approve.mutate({ adjustmentId: adjustment.id })}
                          >
                            Approve
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setReason("");
                              setRejecting(adjustment);
                            }}
                          >
                            Reject
                          </Button>
                        </>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>

      <Dialog open={rejecting !== null} onOpenChange={(open) => !open && !reject.isPending && setRejecting(null)}>
        <DialogContent>
          {rejecting ? (
            <>
              <DialogHeader>
                <DialogTitle>Reject {rejecting.number}?</DialogTitle>
                <DialogDescription>
                  {`${formatPKRPrecise(rejecting.amount)} will not change ${rejecting.customer?.name ?? "the distributor"}'s balance. The person who recorded it can edit it and send it back.`}
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-col gap-2">
                <Label htmlFor="adjustment-reject-reason">Reason</Label>
                <Textarea
                  id="adjustment-reject-reason"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder="e.g. Amount does not match the old books"
                  maxLength={500}
                  disabled={reject.isPending}
                />
              </div>
              <DialogFooter>
                <Button variant="outline" disabled={reject.isPending} onClick={() => setRejecting(null)}>
                  Go back
                </Button>
                <Button
                  variant="destructive"
                  disabled={reject.isPending || reason.trim().length === 0}
                  onClick={() =>
                    reject.mutate(
                      { adjustmentId: rejecting.id, reason: reason.trim() },
                      { onSuccess: () => setRejecting(null) },
                    )
                  }
                >
                  {reject.isPending ? "Rejecting..." : "Reject"}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
