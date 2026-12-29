import { useEffect, useState } from "react";
import { format } from "date-fns";
import { Scale } from "lucide-react";
import { ResponsiveDialog } from "@/components/custom/responsive-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import {
  type CustomerLedgerAdjustment,
  useEditLedgerAdjustment,
  useRecordLedgerAdjustment,
} from "@/hooks/sales/use-ledger-adjustments";
import {
  LEDGER_ADJUSTMENT_REASON_MAX,
  ledgerAdjustmentFieldsSchema,
  type LedgerAdjustmentDirection,
} from "@/lib/sales/ledger-adjustments";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customerId: string;
  /** Set to edit this adjustment; leave out to add a new one. */
  adjustment?: CustomerLedgerAdjustment | null;
};

const EDIT_NOTE: Record<CustomerLedgerAdjustment["status"], string> = {
  waiting: "It stays waiting for approval.",
  approved:
    "It is approved now. Saving undoes what it did to the balance, and the new version waits for approval again.",
  rejected: "Saving sends it back for approval.",
  deleted: "",
};

/** Add or edit a manual debit or credit on a distributor's ledger. */
export function LedgerAdjustmentFormDialog({ open, onOpenChange, customerId, adjustment }: Props) {
  const record = useRecordLedgerAdjustment();
  const edit = useEditLedgerAdjustment();
  const [direction, setDirection] = useState<LedgerAdjustmentDirection>("debit");
  const [amount, setAmount] = useState("");
  const [adjustmentDate, setAdjustmentDate] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDirection(adjustment?.direction ?? "debit");
    setAmount(adjustment ? String(Number(adjustment.amount)) : "");
    setAdjustmentDate(adjustment?.adjustmentDate ?? format(new Date(), "yyyy-MM-dd"));
    setReason(adjustment?.reason ?? "");
    setError(null);
  }, [open, adjustment]);

  const pending = record.isPending || edit.isPending;

  const submit = async () => {
    const parsed = ledgerAdjustmentFieldsSchema.safeParse({
      direction,
      amount: amount.trim() === "" ? Number.NaN : Number(amount),
      adjustmentDate,
      reason,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check the form");
      return;
    }
    setError(null);
    if (adjustment) {
      await edit.mutateAsync({ adjustmentId: adjustment.id, fields: parsed.data });
    } else {
      await record.mutateAsync({ customerId, fields: parsed.data });
    }
    onOpenChange(false);
  };

  return (
    <ResponsiveDialog
      title={adjustment ? `Edit ${adjustment.number}` : "Add adjustment"}
      description={
        adjustment
          ? EDIT_NOTE[adjustment.status]
          : "An amount with no invoice behind it. It changes nothing until someone approves it."
      }
      open={open}
      onOpenChange={(next) => !pending && onOpenChange(next)}
      icon={Scale}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit().catch(() => {});
        }}
      >
        <div className="flex flex-col gap-2">
          <Label>Type</Label>
          <RadioGroup
            value={direction}
            onValueChange={(value) => setDirection(value as LedgerAdjustmentDirection)}
            className="grid grid-cols-2 gap-2"
            disabled={pending}
          >
            <Label htmlFor="adjustment-debit" className="flex items-start gap-2 rounded-md border p-3 font-normal">
              <RadioGroupItem id="adjustment-debit" value="debit" />
              <span className="flex flex-col gap-0.5">
                <span className="font-medium">Debit</span>
                <span className="text-xs text-muted-foreground">They owe more</span>
              </span>
            </Label>
            <Label htmlFor="adjustment-credit" className="flex items-start gap-2 rounded-md border p-3 font-normal">
              <RadioGroupItem id="adjustment-credit" value="credit" />
              <span className="flex flex-col gap-0.5">
                <span className="font-medium">Credit</span>
                <span className="text-xs text-muted-foreground">They owe less</span>
              </span>
            </Label>
          </RadioGroup>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <Label htmlFor="adjustment-amount">Amount (Rs)</Label>
            <Input
              id="adjustment-amount"
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              placeholder="0.00"
              disabled={pending}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="adjustment-date">Date</Label>
            <Input
              id="adjustment-date"
              type="date"
              value={adjustmentDate}
              onChange={(event) => setAdjustmentDate(event.target.value)}
              disabled={pending}
            />
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="adjustment-reason">Reason</Label>
          <Textarea
            id="adjustment-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={LEDGER_ADJUSTMENT_REASON_MAX}
            placeholder="e.g. Balance carried over from the old books"
            disabled={pending}
          />
          <span className="text-right text-xs text-muted-foreground">
            {reason.length}/{LEDGER_ADJUSTMENT_REASON_MAX}
          </span>
        </div>

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending}>
            {pending ? "Saving..." : adjustment ? "Save and send for approval" : "Add adjustment"}
          </Button>
        </div>
      </form>
    </ResponsiveDialog>
  );
}
