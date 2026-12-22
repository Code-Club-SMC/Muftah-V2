import { useState } from "react";
import { Briefcase, Check, PiggyBank, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
import { useDecideTimeExceptions } from "@/hooks/hr/use-time-exceptions";
import { useApplyCompensatoryCoverBulk } from "@/hooks/hr/use-compensatory-bank";
import type { TimeExceptionDecision } from "@/lib/attendance/time-exceptions";

export type TimeExceptionSelection = {
  /** Late, early and missed-shift items to decide. */
  itemIds: string[];
  /** Attendance days those items sit on, for covering from the bank. */
  attendanceIds: string[];
};

type PendingDecision = TimeExceptionSelection & { status: TimeExceptionDecision };

const DECISION_TITLES: Record<TimeExceptionDecision, string> = {
  approved_official: "Approve as company work",
  approved_excused: "Excuse",
  rejected: "Reject",
  pending: "Move back to pending",
};

/** Confirms a decision for one or many items. Shared by the Approval Center and the attendance log. */
export function TimeExceptionDecisionDialog({
  decision,
  onClose,
  onDone,
}: {
  decision: PendingDecision | null;
  onClose: () => void;
  onDone?: () => void;
}) {
  const [note, setNote] = useState("");
  const [coverFromBank, setCoverFromBank] = useState(false);
  const decide = useDecideTimeExceptions();
  const cover = useApplyCompensatoryCoverBulk();
  const noteRequired = decision?.status === "approved_official";
  const isReject = decision?.status === "rejected";
  const pending = decide.isPending || cover.isPending;

  const confirm = () => {
    if (!decision) return;
    decide.mutate(
      { ids: decision.itemIds, status: decision.status, note: note.trim() || undefined },
      {
        onSuccess: () => {
          const finish = () => {
            setNote("");
            onDone?.();
            onClose();
          };
          // Rejected minutes cost pay; the bank can pay them back straight away.
          if (isReject && coverFromBank && decision.attendanceIds.length)
            cover.mutate(decision.attendanceIds, { onSettled: finish });
          else finish();
        },
      },
    );
  };

  return (
    <AlertDialog open={!!decision} onOpenChange={(isOpen) => !isOpen && !pending && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{decision ? DECISION_TITLES[decision.status] : ""}</AlertDialogTitle>
          <AlertDialogDescription>
            {isReject
              ? `${decision?.itemIds.length ?? 0} item(s) will be deducted from salary.`
              : `${decision?.itemIds.length ?? 0} item(s) will not be deducted.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Textarea
          placeholder={noteRequired ? "What was the company work? (required)" : "Note (optional)"}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        {isReject && (
          <div className="flex items-start gap-2">
            <Checkbox
              id="cover-from-bank"
              checked={coverFromBank}
              onCheckedChange={(checked) => setCoverFromBank(checked === true)}
            />
            <Label htmlFor="cover-from-bank" className="text-sm font-normal leading-snug">
              Cover the rejected time from the comp-off bank where hours are available.
              Days without enough bank hours are still deducted.
            </Label>
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={pending || (noteRequired && !note.trim())}
            onClick={(event) => {
              // Keep the dialog open until the save (and any bank cover) finishes.
              event.preventDefault();
              confirm();
            }}
          >
            {pending ? "Saving…" : "Confirm"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Buttons shown while items are selected: decide them together or cover them from the bank. */
export function TimeExceptionBulkActions({
  selection,
  label,
  onDone,
}: {
  selection: TimeExceptionSelection;
  label: string;
  onDone: () => void;
}) {
  const [decision, setDecision] = useState<PendingDecision | null>(null);
  const cover = useApplyCompensatoryCoverBulk();
  const open = (status: TimeExceptionDecision) => setDecision({ ...selection, status });
  const noItems = selection.itemIds.length === 0;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-muted-foreground">{label}</span>
      <Button size="sm" variant="outline" disabled={noItems} onClick={() => open("approved_official")}>
        <Briefcase className="size-3.5" /> Company work
      </Button>
      <Button size="sm" variant="outline" disabled={noItems} onClick={() => open("approved_excused")}>
        <Check className="size-3.5" /> Excuse
      </Button>
      <Button size="sm" variant="outline" disabled={noItems} onClick={() => open("rejected")}>
        <X className="size-3.5" /> Reject
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={cover.isPending || selection.attendanceIds.length === 0}
        onClick={() => cover.mutate(selection.attendanceIds, { onSuccess: onDone })}
      >
        <PiggyBank className="size-3.5" /> {cover.isPending ? "Covering…" : "Use bank hours"}
      </Button>
      <TimeExceptionDecisionDialog decision={decision} onClose={() => setDecision(null)} onDone={onDone} />
    </div>
  );
}
