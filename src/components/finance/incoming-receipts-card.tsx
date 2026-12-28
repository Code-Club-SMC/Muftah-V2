import { useState } from "react";
import { format } from "date-fns";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useViewerAccess } from "@/hooks/use-viewer-access";
import { formatPKRPrecise } from "@/lib/currency-format";
import {
  getReceiptReviewBlock,
  INCOMING_RECEIPT_KIND_LABELS,
  INCOMING_RECEIPT_REJECT_EFFECT,
  type IncomingReceiptStatus,
} from "@/lib/finance/incoming-receipts";
import { invalidateFinanceQueries } from "@/lib/finance/invalidate-finance";
import {
  approveIncomingReceiptFn,
  getIncomingReceiptsFn,
  rejectIncomingReceiptFn,
} from "@/server-functions/finance/incoming-receipts-fn";

type View = "pending" | "history";
type Receipt = Awaited<ReturnType<typeof getIncomingReceiptsFn>>["data"][number];

const STATUS_LABELS: Record<IncomingReceiptStatus, string> = {
  pending: "Waiting for approval",
  approved: "Approved",
  rejected: "Rejected",
  cancelled: "Withdrawn",
};

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

/** By-product sales and supplier refunds waiting for approval, on the Income Approvals page. */
export function IncomingReceiptsCard() {
  const [view, setView] = useState<View>("pending");
  const [page, setPage] = useState(1);
  const [rejecting, setRejecting] = useState<Receipt | null>(null);
  const [reason, setReason] = useState("");
  const queryClient = useQueryClient();
  const { data: viewerAccess } = useViewerAccess();
  const reviewer = {
    id: viewerAccess?.user.id ?? "",
    isSuperAdmin: viewerAccess?.permissions.includes("*") ?? false,
  };

  const query = useQuery({
    queryKey: ["incoming-receipts", view, page],
    queryFn: () => getIncomingReceiptsFn({ data: { view, page, limit: 25 } }),
    staleTime: 15_000,
  });

  const refresh = async () => {
    invalidateFinanceQueries(queryClient);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["incoming-receipts"] }),
      queryClient.invalidateQueries({ queryKey: ["by-products"] }),
      queryClient.invalidateQueries({ queryKey: ["suppliers"] }),
    ]);
  };

  const approve = useMutation({
    mutationFn: (receiptId: string) => approveIncomingReceiptFn({ data: { receiptId } }),
    onSuccess: async () => {
      toast.success("Money approved and added to the account");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error, "Could not approve")),
  });

  const reject = useMutation({
    mutationFn: (input: { receiptId: string; reason: string }) => rejectIncomingReceiptFn({ data: input }),
    onSuccess: async () => {
      toast.success("Rejected");
      setRejecting(null);
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error, "Could not reject")),
  });

  const rows = query.data?.data ?? [];

  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle>{view === "pending" ? "Other money waiting for approval" : "Other money history"}</CardTitle>
        <CardDescription>
          By-product sales and supplier refunds. The account is credited only when approved.
        </CardDescription>
        <CardAction>
          <Badge variant={view === "pending" ? "secondary" : "outline"}>{query.data?.total ?? 0} records</Badge>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <Tabs
          value={view}
          onValueChange={(value) => {
            setView(value as View);
            setPage(1);
          }}
        >
          <TabsList aria-label="Other money views">
            <TabsTrigger value="pending">Waiting</TabsTrigger>
            <TabsTrigger value="history">History</TabsTrigger>
          </TabsList>
        </Tabs>

        {query.isPending ? (
          <div className="flex min-h-40 items-center justify-center gap-2 text-muted-foreground">
            <Spinner />
            Loading...
          </div>
        ) : query.isError ? (
          <p className="text-sm text-muted-foreground">Could not load. Refresh to try again.</p>
        ) : rows.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {view === "pending" ? "Nothing waiting." : "No decisions yet."}
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>What</TableHead>
                <TableHead>Into account</TableHead>
                <TableHead>Recorded</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((receipt) => {
                const block = getReceiptReviewBlock(receipt, reviewer);
                return (
                  <TableRow key={receipt.id}>
                    <TableCell className="whitespace-normal">
                      <div className="flex flex-col gap-1">
                        <span className="font-medium">{INCOMING_RECEIPT_KIND_LABELS[receipt.kind]}</span>
                        <span className="text-xs text-muted-foreground">{receipt.description}</span>
                      </div>
                    </TableCell>
                    <TableCell>{receipt.wallet?.name ?? "—"}</TableCell>
                    <TableCell>
                      <div className="flex flex-col gap-1 text-xs">
                        <span>{format(new Date(receipt.createdAt), "dd MMM yyyy, h:mm a")}</span>
                        <span className="text-muted-foreground">by {receipt.recordedBy?.name ?? "Unknown"}</span>
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col gap-1">
                        <Badge variant={receipt.status === "approved" ? "default" : receipt.status === "pending" ? "secondary" : "outline"}>
                          {STATUS_LABELS[receipt.status]}
                        </Badge>
                        {receipt.reviewNote ? (
                          <span className="max-w-48 text-xs text-muted-foreground">{receipt.reviewNote}</span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">
                      {formatPKRPrecise(receipt.amount)}
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-2">
                        {receipt.status !== "pending" ? (
                          <span className="text-xs text-muted-foreground">
                            {receipt.reviewedBy?.name ? `By ${receipt.reviewedBy.name}` : "No action"}
                          </span>
                        ) : block ? (
                          <span className="text-xs text-muted-foreground" title={block}>
                            You recorded this
                          </span>
                        ) : (
                          <>
                            <Button size="sm" disabled={approve.isPending} onClick={() => approve.mutate(receipt.id)}>
                              Approve
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setReason("");
                                setRejecting(receipt);
                              }}
                            >
                              Reject
                            </Button>
                          </>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
      {query.data && query.data.pageCount > 1 ? (
        <CardFooter className="justify-between border-t">
          <span className="text-sm text-muted-foreground">
            Page {page} of {query.data.pageCount}
          </span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={page === 1} onClick={() => setPage((value) => value - 1)}>
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={page >= query.data.pageCount}
              onClick={() => setPage((value) => value + 1)}
            >
              Next
            </Button>
          </div>
        </CardFooter>
      ) : null}

      <Dialog open={rejecting !== null} onOpenChange={(open) => !open && !reject.isPending && setRejecting(null)}>
        <DialogContent>
          {rejecting ? (
            <>
              <DialogHeader>
                <DialogTitle>Reject {INCOMING_RECEIPT_KIND_LABELS[rejecting.kind].toLowerCase()}?</DialogTitle>
                <DialogDescription>
                  {`${formatPKRPrecise(rejecting.amount)} will not be added to ${rejecting.wallet?.name ?? "the account"}. ${INCOMING_RECEIPT_REJECT_EFFECT[rejecting.kind]}`}
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-col gap-2">
                <Label htmlFor="receipt-reject-reason">Reason</Label>
                <Textarea
                  id="receipt-reject-reason"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder="e.g. Money never arrived"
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
                  disabled={reject.isPending || reason.trim().length < 3}
                  onClick={() => reject.mutate({ receiptId: rejecting.id, reason: reason.trim() })}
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
