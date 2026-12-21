import { replaceRecipeFn } from "@/server-functions/inventory/recipes/replace-recipe-fn";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

export const useReplaceRecipe = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: replaceRecipeFn,
    onSuccess: () => {
      toast.success("New version saved. Prices were copied from the old version.");
      for (const key of [
        "recipes",
        "recipe",
        "low-stock-alerts",
        "batch-packing",
        "packaging-format-options",
        "operator-packaging",
        "packaging-allocations",
        "products",
      ]) {
        queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
    onError: (error) => {
      toast.error(error.message || "Failed to save the new version");
    },
  });
};
