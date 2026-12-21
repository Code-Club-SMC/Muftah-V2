import { createServerFn } from "@tanstack/react-start";
import { db } from "@/db";
import { requireManufacturingManageMiddleware } from "@/lib/middlewares";
import { createRecipeSchema } from "@/lib/validators/validators";
import { createPackagingFormat } from "./create-packaging-format-core.server";

export const createRecipeFn = createServerFn({ method: "POST" })
  .middleware([requireManufacturingManageMiddleware])
  .inputValidator(createRecipeSchema)
  .handler(async ({ data }) => {
    return await db.transaction((tx) => createPackagingFormat(tx, data));
  });
