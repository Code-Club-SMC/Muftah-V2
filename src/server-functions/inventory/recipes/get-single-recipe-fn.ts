import { createServerFn } from "@tanstack/react-start";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { recipes } from "@/db/schemas/inventory-schema";
import { withLiveEstimates } from "@/lib/production/cost-estimate.server";
import { getPackagingFormatLocks } from "@/lib/production/packaging-format-lock.server";
import { requireManufacturingViewMiddleware } from "@/lib/middlewares";
import { z } from "zod";

const getRecipeParams = z.object({
  id: z.string(),
});

export const getRecipeFn = createServerFn()
  .middleware([requireManufacturingViewMiddleware])
  .inputValidator(getRecipeParams)
  .handler(async ({ data }) => {
    const result = await db.query.recipes.findFirst({
      where: eq(recipes.id, data.id),
      with: {
        product: true,
        formula: true,
        containerPackaging: true,
        cartonPackaging: true,
        ingredients: {
          with: {
            chemical: true,
          },
        },
        packaging: {
          with: {
            packagingMaterial: true,
          },
        },
      },
    });

    if (!result) {
      throw new Error("Packaging Format not found");
    }

    const [[live], locks, replacedBy, previousVersions] = await Promise.all([
      withLiveEstimates(db, [result]),
      getPackagingFormatLocks(db, [result.id]),
      result.replacedById
        ? db.query.recipes.findFirst({
            where: eq(recipes.id, result.replacedById),
            columns: { id: true, name: true },
          })
        : undefined,
      db.query.recipes.findMany({
        where: eq(recipes.replacedById, result.id),
        columns: { id: true, name: true },
      }),
    ]);
    const lock = locks.get(result.id) ?? {
      isDefinitionLocked: false,
      lockReason: null,
    };
    return { ...live, ...lock, replacedBy: replacedBy ?? null, previousVersions };
  });
