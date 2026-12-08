import { createServerFn } from "@tanstack/react-start";
import { db } from "@/db";
import { requireAuthMiddleware } from "@/lib/middlewares";
import { editBatchProducedCore, editBatchProducedSchema } from "./edit-batch-produced-core.server";

export const editBatchProducedFn = createServerFn({ method: "POST" })
  .middleware([requireAuthMiddleware])
  .inputValidator(editBatchProducedSchema)
  .handler(({ data, context }) => db.transaction(tx => editBatchProducedCore(tx, data, {
    id: context.session.user.id, name: context.session.user.name, permissions: context.authContext.permissions,
  })));
