import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  applyCompensatoryCoverFn,
  applyCompensatoryCoverBulkFn,
  cancelCompensatoryCashOutFn,
  createCompensatoryCashOutFn,
  listCompensatoryCashOutsFn,
  listCompensatoryLedgerFn,
} from "@/server-functions/hr/attendance/compensatory-bank-fn";

const BANK_QUERY_KEYS = [
  ["employee-attendance-log"],
  ["comp-cash-outs"],
  ["daily-attendance"],
  ["employees"],
  ["employee"],
  ["payroll"],
  ["payrolls"],
  ["payroll-dashboard"],
  ["payslip-preview"],
];

function useInvalidateBank() {
  const queryClient = useQueryClient();
  return () => {
    for (const queryKey of BANK_QUERY_KEYS)
      queryClient.invalidateQueries({ queryKey });
  };
}

// Nested under the attendance-log key: every mutation that moves bank hours
// already invalidates that log, so the history refreshes with it.
export const useCompensatoryLedger = (employeeId: string) =>
  useQuery({
    queryKey: ["employee-attendance-log", "comp-ledger", employeeId],
    queryFn: () => listCompensatoryLedgerFn({ data: { employeeId } }),
  });

export const useCompensatoryCashOuts = (employeeId: string) =>
  useQuery({
    queryKey: ["comp-cash-outs", employeeId],
    queryFn: () => listCompensatoryCashOutsFn({ data: { employeeId } }),
  });

export const useApplyCompensatoryCover = () => {
  const invalidate = useInvalidateBank();
  return useMutation({
    mutationFn: (data: { attendanceId: string; hours: number }) =>
      applyCompensatoryCoverFn({ data }),
    onSuccess: (_, { hours }) => {
      invalidate();
      toast.success(
        hours > 0 ? `${hours}h applied from the bank` : "Bank cover removed",
      );
    },
    onError: (err) => toast.error(err.message || "Failed to update bank cover"),
  });
};

export const useApplyCompensatoryCoverBulk = () => {
  const invalidate = useInvalidateBank();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (attendanceIds: string[]) =>
      applyCompensatoryCoverBulkFn({ data: { attendanceIds } }),
    onSuccess: ({ covered, hours, skipped }) => {
      invalidate();
      queryClient.invalidateQueries({ queryKey: ["time-exceptions"] });
      if (covered === 0) {
        toast.info("Nothing to cover: no unpaid short time, or no hours left in the bank");
        return;
      }
      toast.success(
        `${hours}h covered from the bank on ${covered} day${covered !== 1 ? "s" : ""}` +
          (skipped > 0 ? ` · ${skipped} skipped` : ""),
      );
    },
    onError: (err) => toast.error(err.message || "Failed to cover from the bank"),
  });
};

export const useCreateCompensatoryCashOut = () => {
  const invalidate = useInvalidateBank();
  return useMutation({
    mutationFn: (data: {
      employeeId: string;
      kind: "cash_out" | "final_settlement";
      hours?: number;
      notes?: string;
    }) => createCompensatoryCashOutFn({ data }),
    onSuccess: (created) => {
      invalidate();
      toast.success(
        `${Number(created.hours)}h will be paid in the next generated payslip`,
      );
    },
    onError: (err) => toast.error(err.message || "Failed to record cash-out"),
  });
};

export const useCancelCompensatoryCashOut = () => {
  const invalidate = useInvalidateBank();
  return useMutation({
    mutationFn: (id: string) => cancelCompensatoryCashOutFn({ data: { id } }),
    onSuccess: () => {
      invalidate();
      toast.success("Cash-out cancelled; hours returned to the bank");
    },
    onError: (err) => toast.error(err.message || "Failed to cancel cash-out"),
  });
};
