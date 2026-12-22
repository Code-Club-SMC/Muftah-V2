import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  archiveCategoryFieldFn,
  archiveCategoryFieldOptionFn,
  createCategoryFieldFn,
  createCategoryFieldOptionFn,
  createExpenseCategoryFn,
  listAllExpenseCategoriesFn,
  listCategoryFieldsFn,
  updateCategoryFieldFn,
  updateExpenseCategoryFn,
} from "@/server-functions/finance/expense-categories-fn";

export const expenseCategoryKeys = {
  root: ["expense-categories"] as const,
  all: ["expense-categories", "all"] as const,
  fields: (categoryId: string) => ["expense-categories", "fields", categoryId] as const,
};

export const useAllExpenseCategories = () =>
  useQuery({ queryKey: expenseCategoryKeys.all, queryFn: () => listAllExpenseCategoriesFn() });

export const useCategoryFields = (categoryId: string | null) =>
  useQuery({
    queryKey: expenseCategoryKeys.fields(categoryId ?? ""),
    queryFn: () => listCategoryFieldsFn({ data: { categoryId: categoryId! } }),
    enabled: !!categoryId,
  });

const useCategoryMutation = <TInput,>(
  fn: (input: { data: TInput }) => Promise<unknown>,
  success?: string,
) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: expenseCategoryKeys.root }),
        queryClient.invalidateQueries({ queryKey: ["expenses"] }),
      ]);
      if (success) toast.success(success);
    },
    onError: (err: Error) => toast.error(err.message || "Something went wrong"),
  });
};

export const useCreateExpenseCategory = () =>
  useCategoryMutation(createExpenseCategoryFn, "Category added");
export const useUpdateExpenseCategory = () => useCategoryMutation(updateExpenseCategoryFn);
export const useCreateCategoryField = () =>
  useCategoryMutation(createCategoryFieldFn, "Detail added");
export const useUpdateCategoryField = () => useCategoryMutation(updateCategoryFieldFn);
export const useRemoveCategoryField = () =>
  useCategoryMutation(archiveCategoryFieldFn, "Detail removed");
export const useCreateCategoryOption = () => useCategoryMutation(createCategoryFieldOptionFn);
export const useRemoveCategoryOption = () => useCategoryMutation(archiveCategoryFieldOptionFn);
