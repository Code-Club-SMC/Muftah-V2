import { createServerFn } from "@tanstack/react-start";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { recipes } from "@/db/schemas/inventory-schema";
import { requireManufacturingViewMiddleware } from "@/lib/middlewares";
import { getPackagingFormatLocks } from "@/lib/production/packaging-format-lock.server";

export const getRecipesFn = createServerFn()
  .middleware([requireManufacturingViewMiddleware])
  .handler(async () => {
    const results = await db.query.recipes.findMany({
      where: and(eq(recipes.isActive, true), isNull(recipes.replacedById)),
      with: {
        product: true,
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

    const locks = await getPackagingFormatLocks(
      db,
      results.map((row) => row.id),
    );

    return results.map((row) => {
      const lock = locks.get(row.id) ?? {
        isDefinitionLocked: false,
        lockReason: null,
      };
      return { ...row, ...lock };
    });
  });
