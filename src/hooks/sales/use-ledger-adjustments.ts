import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { LedgerAdjustmentFields } from "@/lib/sales/ledger-adjustments";
import {
  approveLedgerAdjustmentFn,
  listWaitingLedgerAdjustmentsFn,
  rejectLedgerAdjustmentFn,
} from "@/server-functions/finance/ledger-adjustment-approvals-fn";
import {
  deleteLedgerAdjustmentFn,
  editLedgerAdjustmentFn,
  getLedgerAdjustmentVoucherFn,
  listCustomerLedgerAdjustmentsFn,
  recordLedgerAdjustmentFn,
} from "@/server-functions/sales/ledger-adjustments-fn";

export type CustomerLedgerAdjustment = Awaited<ReturnType<typeof listCustomerLedgerAdjustmentsFn>>[number];
export type WaitingLedgerAdjustment = Awaited<ReturnType<typeof listWaitingLedgerAdjustmentsFn>>[number];
export type LedgerAdjustmentVoucher = Awaited<ReturnType<typeof getLedgerAdjustmentVoucherFn>>;

export const ledgerAdjustmentKeys = {
  all: ["ledger-adjustments"] as const,
  customer: (customerId: string) => [...ledgerAdjustmentKeys.all, "customer", customerId] as const,
  waiting: () => [...ledgerAdjustmentKeys.all, "waiting"] as const,
  voucher: (adjustmentId: string) => [...ledgerAdjustmentKeys.all, "voucher", adjustmentId] as const,
};

export const ledgerAdjustmentQueries = {
  customer: (customerId: string) =>
    queryOptions({
      queryKey: ledgerAdjustmentKeys.customer(customerId),
      queryFn: () => listCustomerLedgerAdjustmentsFn({ data: { customerId } }),
      staleTime: 15_000,
    }),
  waiting: () =>
    queryOptions({
      queryKey: ledgerAdjustmentKeys.waiting(),
      queryFn: () => listWaitingLedgerAdjustmentsFn(),
      staleTime: 15_000,
    }),
  voucher: (adjustmentId: string) =>
    queryOptions({
      queryKey: ledgerAdjustmentKeys.voucher(adjustmentId),
      queryFn: () => getLedgerAdjustmentVoucherFn({ data: { adjustmentId } }),
    }),
};

export function useCustomerLedgerAdjustments(customerId: string) {
  return useQuery(ledgerAdjustmentQueries.customer(customerId));
}

export function useWaitingLedgerAdjustments(enabled = true) {
  return useQuery({ ...ledgerAdjustmentQueries.waiting(), enabled });
}

export function useLedgerAdjustmentVoucher(adjustmentId: string | null) {
  return useQuery({
    ...ledgerAdjustmentQueries.voucher(adjustmentId ?? ""),
    enabled: Boolean(adjustmentId),
  });
}

// An approved adjustment moves balances, invoices, store credit and recovery slips.
const relatedQueryKeys = [
  ["invoices"],
  ["customers"],
  ["payments"],
  ["payment-settlement"],
  ["credit-recovery"],
  ["customer-credit"],
  ["distributor-profile"],
  ["distributor-ledger"],
  ["recovery-commission"],
] as const;

function useAdjustmentInvalidation() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ledgerAdjustmentKeys.all }),
      ...relatedQueryKeys.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    ]);
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function useRecordLedgerAdjustment() {
  const invalidate = useAdjustmentInvalidation();
  return useMutation({
    mutationKey: ["ledger-adjustments", "record"],
    mutationFn: (data: { customerId: string; fields: LedgerAdjustmentFields }) =>
      recordLedgerAdjustmentFn({ data }),
    onSuccess: async (row) => {
      toast.success(`${row.number} recorded. It is waiting for approval.`);
      await invalidate();
    },
    onError: (error) => toast.error(errorMessage(error, "Could not record the adjustment")),
  });
}

export function useEditLedgerAdjustment() {
  const invalidate = useAdjustmentInvalidation();
  return useMutation({
    mutationKey: ["ledger-adjustments", "edit"],
    mutationFn: (data: { adjustmentId: string; fields: LedgerAdjustmentFields }) =>
      editLedgerAdjustmentFn({ data }),
    onSuccess: async (row) => {
      toast.success(`${row.number} saved. It is waiting for approval.`);
      await invalidate();
    },
    onError: (error) => toast.error(errorMessage(error, "Could not save the adjustment")),
  });
}

export function useDeleteLedgerAdjustment() {
  const invalidate = useAdjustmentInvalidation();
  return useMutation({
    mutationKey: ["ledger-adjustments", "delete"],
    mutationFn: (data: { adjustmentId: string; reason: string }) => deleteLedgerAdjustmentFn({ data }),
    onSuccess: async (row) => {
      toast.success(`${row.number} deleted`);
      await invalidate();
    },
    onError: (error) => toast.error(errorMessage(error, "Could not delete the adjustment")),
  });
}

export function useApproveLedgerAdjustment() {
  const invalidate = useAdjustmentInvalidation();
  return useMutation({
    mutationKey: ["ledger-adjustments", "approve"],
    mutationFn: (data: { adjustmentId: string }) => approveLedgerAdjustmentFn({ data }),
    onSuccess: async (row) => {
      toast.success(`${row.number} approved`);
      await invalidate();
    },
    onError: (error) => toast.error(errorMessage(error, "Could not approve the adjustment")),
  });
}

export function useRejectLedgerAdjustment() {
  const invalidate = useAdjustmentInvalidation();
  return useMutation({
    mutationKey: ["ledger-adjustments", "reject"],
    mutationFn: (data: { adjustmentId: string; reason: string }) => rejectLedgerAdjustmentFn({ data }),
    onSuccess: async (row) => {
      toast.success(`${row.number} rejected`);
      await invalidate();
    },
    onError: (error) => toast.error(errorMessage(error, "Could not reject the adjustment")),
  });
}
