import { createServerFn } from "@tanstack/react-start";
import { db } from "@/db";
import { logActivityQuiet } from "@/lib/activity-logger.server";
import { requireAuthMiddleware } from "@/lib/middlewares";
import { editBatchProducedCore, editBatchProducedSchema } from "./edit-batch-produced-core.server";

export const editBatchProducedFn = createServerFn({ method: "POST" })
  .middleware([requireAuthMiddleware])
  .inputValidator(editBatchProducedSchema)
  .handler(async ({ data, context }) => {
    const actor = { id: context.session.user.id, name: context.session.user.name, permissions: context.authContext.permissions };
    const { activity, ...result } = await db.transaction(tx => editBatchProducedCore(tx, data, actor));
    await Promise.all(activity.map(logActivityQuiet));
    return result;
  });
