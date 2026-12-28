import { useEffect, useState } from "react";
import { format } from "date-fns";
import { Check, ChevronLeft, ChevronRight, X } from "lucide-react";
import { toast } from "sonner";
import { GenericEmpty } from "@/components/custom/empty";
import { GenericLoader } from "@/components/custom/generic-loader";
import { FinanceEmptyIllustration } from "@/components/illustrations/FinanceEmptyIllustration";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import {
  useApproveExpense,
  useExpenses,
  useRejectExpense,
  useWallets,
} from "@/hooks/finance/use-finance";
import { useViewerAccess } from "@/hooks/use-viewer-access";
import { isOverdrawConfirmError } from "@/lib/finance/expense-corrections";
import { formatRupees, getBalanceAfter } from "@/lib/finance/expense-entry";
import { getExpenseReviewBlock } from "@/lib/finance/expense-status";
import type { ExpenseListItem } from "@/lib/types/finance-types";
import { cn } from "@/lib/utils";
import { ExpenseDetailSheet } from "./expense-detail-sheet";
import { OverdrawConfirmDialog } from "./overdraw-confirm-dialog";

const PAGE_SIZE = 25;
const MIN_REASON_LENGTH = 3;
const noop = () => {};

export function ExpenseApprovalsPage() {
  const [page, setPage] = useState(1);
  const { data, isLoading, isError, refetch } = useExpenses({ status: "pending", page, limit: PAGE_SIZE });
  const { data: wallets = [] } = useWallets();
  const { data: viewerAccess } = useViewerAccess();
  const approve = useApproveExpense();

  const [detail, setDetail] = useState<ExpenseListItem | null>(null);
  const [rejecting, setRejecting] = useState<ExpenseListItem | null>(null);
  const [overdrawing, setOverdrawing] = useState<ExpenseListItem | null>(null);

  const reviewer = {
    id: viewerAccess?.user.id ?? "",
    isSuperAdmin: viewerAccess?.permissions.includes("*") ?? false,
  };
  const expenses = data?.data ?? [];
  const total = data?.total ?? 0;
  const pageCount = Math.max(1, data?.pageCount ?? 1);

  // Approving the last row of a page leaves it empty; step back so the list does not look finished.
  useEffect(() => {
    if (data && page > 1 && expenses.length === 0) setPage((current) => current - 1);
  }, [data, page, expenses.length]);

  // Null when balances are not visible to this reviewer; the server still guards overdrafts.
  const balanceOf = (expense: ExpenseListItem) =>
    wallets.find((wallet) => wallet.id === expense.wallet?.id)?.balance ?? null;
  const balanceAfterApproval = (expense: ExpenseListItem) => {
    const balance = balanceOf(expense);
    return balance === null ? null : getBalanceAfter(balance, expense.amount);
  };

  const runApprove = (expense: ExpenseListItem, allowOverdraw = false) => {
    if (approve.isPending) return;
    approve.mutate(
      { data: { expenseId: expense.id, allowOverdraw } },
      {
        onSuccess: () => {
          setOverdrawing(null);
          if (detail?.id === expense.id) setDetail(null);
        },
        onError: (error: Error) => {
          if (isOverdrawConfirmError(error)) setOverdrawing(expense);
        },
      },
    );
  };

  const startApprove = (expense: ExpenseListItem) => {
    // Warn before the account goes below zero; the server asks again if the balance moved meanwhile.
    const after = balanceAfterApproval(expense);
    if (after !== null && Number(after) < 0) return void setOverdrawing(expense);
    runApprove(expense);
  };

  const actions = (expense: ExpenseListItem) => {
    const block = getExpenseReviewBlock(expense, reviewer);
    return (
      <div className="flex flex-col items-stretch gap-2" onClick={(event) => event.stopPropagation()}>
        <Button
          size="sm"
          className="rounded-none shadow-none"
          disabled={Boolean(block) || approve.isPending}
          title={block ?? "Approve and take the money from the account"}
          onClick={() => startApprove(expense)}
        >
          <Check className="mr-1 size-3.5" />
          Approve
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="rounded-none text-rose-600 shadow-none hover:text-rose-700"
          disabled={Boolean(block) || approve.isPending}
          title={block ?? "Reject"}
          onClick={() => setRejecting(expense)}
        >
          <X className="mr-1 size-3.5" />
          Reject
        </Button>
      </div>
    );
  };

  return (
    // Inline-size containment keeps a wide table from stretching the whole page; the table scrolls instead.
    <div className="space-y-6 [contain:inline-size]">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Expense Approvals</h1>
        <p className="text-sm text-muted-foreground">
          Expenses recorded by hand wait here. Approving takes the money from the account; rejecting takes nothing.
          Nobody can approve an expense they recorded themselves.
        </p>
      </div>

      {isLoading ? (
        <GenericLoader />
      ) : isError ? (
        <div className="flex flex-col items-start gap-3 border border-border/60 p-6 text-sm">
          <p className="font-semibold">Could not load the expenses waiting for approval.</p>
          <p className="text-muted-foreground">Nothing was changed. Check the connection and try again.</p>
          <Button variant="outline" className="rounded-none shadow-none" onClick={() => refetch()}>
            Try again
          </Button>
        </div>
      ) : expenses.length === 0 ? (
        <GenericEmpty
          icon={FinanceEmptyIllustration}
          title="Nothing waiting"
          description="Every recorded expense has been approved or rejected."
        />
      ) : (
        <div className="overflow-x-auto border border-border/60">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>What for</TableHead>
                <TableHead>Paid from</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Recorded by</TableHead>
                <TableHead className="text-right">Decision</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {expenses.map((expense) => {
                const note = expense.description.trim();
                const after = balanceAfterApproval(expense);
                return (
                  <TableRow
                    key={expense.id}
                    tabIndex={0}
                    className="cursor-pointer"
                    onClick={() => setDetail(expense)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") setDetail(expense);
                    }}
                  >
                    <TableCell className="align-top font-medium tabular-nums">
                      {format(new Date(expense.expenseDate), "dd MMM yyyy")}
                    </TableCell>
                    <TableCell className="min-w-44 whitespace-normal align-top">
                      <div className="flex flex-col gap-1">
                        <span>{expense.category?.name ?? "—"}</span>
                        {expense.payee ? <span className="text-xs">Paid to {expense.payee}</span> : null}
                        {note ? <span className="text-xs text-muted-foreground wrap-break-word">{note}</span> : null}
                        {expense.edits.length > 0 ? (
                          <span className="text-xs text-amber-600">Edited after recording; see details</span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="align-top">
                      <div className="flex flex-col gap-0.5">
                        <span>{expense.wallet?.name ?? "—"}</span>
                        {after !== null ? (
                          <span
                            className={cn(
                              "text-xs tabular-nums",
                              Number(after) < 0 ? "text-rose-500" : "text-muted-foreground",
                            )}
                          >
                            {`After approval: ${formatRupees(after)}`}
                          </span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="text-right align-top font-semibold tabular-nums">
                      {formatRupees(expense.amount)}
                    </TableCell>
                    <TableCell className="align-top">{expense.performer?.name ?? "—"}</TableCell>
                    <TableCell className="align-top">{actions(expense)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <div className="flex items-center justify-between border-t border-border/60 px-4 py-3 text-sm text-muted-foreground">
            <span>{`${total} waiting`}</span>
            {pageCount > 1 ? (
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-none shadow-none"
                  disabled={page <= 1}
                  onClick={() => setPage((current) => current - 1)}
                >
                  <ChevronLeft className="size-4" />
                </Button>
                <span>{`Page ${page} of ${pageCount}`}</span>
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-none shadow-none"
                  disabled={page >= pageCount}
                  onClick={() => setPage((current) => current + 1)}
                >
                  <ChevronRight className="size-4" />
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      )}

      <ExpenseDetailSheet
        expense={detail}
        open={detail !== null}
        onOpenChange={(open) => {
          if (!open) setDetail(null);
        }}
        canManage={false}
        onEdit={noop}
        onVoid={noop}
        onSaveTemplate={noop}
      />
      <RejectExpenseDialog
        expense={rejecting}
        open={rejecting !== null}
        onOpenChange={(open) => {
          if (!open) setRejecting(null);
        }}
        onRejected={(expense) => {
          if (detail?.id === expense.id) setDetail(null);
        }}
      />
      <OverdrawConfirmDialog
        open={overdrawing !== null}
        onOpenChange={(open) => {
          if (!open) setOverdrawing(null);
        }}
        walletName={overdrawing?.wallet?.name ?? "This account"}
        balance={(overdrawing && balanceOf(overdrawing)) ?? "0"}
        balanceAfter={(overdrawing && balanceAfterApproval(overdrawing)) ?? "0"}
        confirmLabel="Approve anyway"
        onConfirm={() => overdrawing && runApprove(overdrawing, true)}
        pending={approve.isPending}
      />
    </div>
  );
}

function RejectExpenseDialog({
  expense,
  open,
  onOpenChange,
  onRejected,
}: {
  expense: ExpenseListItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRejected: (expense: ExpenseListItem) => void;
}) {
  const [reason, setReason] = useState("");
  // Keep the last expense on screen while the dialog animates closed after `expense` is cleared.
  const [shown, setShown] = useState<ExpenseListItem | null>(expense);
  const mutation = useRejectExpense();

  useEffect(() => {
    if (expense) setShown(expense);
  }, [expense]);

  useEffect(() => {
    if (open) setReason("");
  }, [open]);

  if (!shown) return null;

  const confirm = () => {
    if (mutation.isPending) return;
    if (reason.trim().length < MIN_REASON_LENGTH) return void toast.error("Please give a reason");
    mutation.mutate(
      { data: { expenseId: shown.id, reason: reason.trim() } },
      {
        onSuccess: () => {
          onRejected(shown);
          onOpenChange(false);
        },
      },
    );
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && mutation.isPending) return;
        onOpenChange(next);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Reject this expense?</AlertDialogTitle>
          <AlertDialogDescription>
            {`${formatRupees(shown.amount)} will not be taken from ${shown.wallet?.name ?? "the account"}. ${shown.performer?.name ?? "The person who recorded it"} sees your reason and can edit it to send it again.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-2">
          <Label htmlFor="reject-reason">Reason</Label>
          <Textarea
            id="reject-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="e.g. Wrong amount, slip shows Rs 1,200"
            maxLength={500}
            disabled={mutation.isPending}
          />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={mutation.isPending}>Go back</AlertDialogCancel>
          <Button
            variant="destructive"
            onClick={confirm}
            disabled={mutation.isPending || reason.trim().length < MIN_REASON_LENGTH}
          >
            {mutation.isPending ? "Rejecting..." : "Reject expense"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
