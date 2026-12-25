import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getSalesSettingsFn, updateSalesSettingsFn } from "@/server-functions/sales/sales-settings-fn";

const settingsKey = ["sales-settings"] as const;

export function useSalesSettings() {
  return useQuery({ queryKey: settingsKey, queryFn: () => getSalesSettingsFn() });
}

export function useUpdateSalesSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: { companyNtn: string }) => updateSalesSettingsFn({ data }),
    onSuccess: async (saved) => {
      queryClient.setQueryData(settingsKey, saved);
      // Print previews carry the NTN, so a cached one would show the old number.
      await queryClient.invalidateQueries({ queryKey: ["invoice-print"] });
    },
  });
}
