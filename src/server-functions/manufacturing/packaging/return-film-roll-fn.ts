import { createServerFn } from "@tanstack/react-start";
import { db } from "@/db";
import { logActivityQuiet } from "@/lib/activity-logger.server";
import { requireAuthMiddleware } from "@/lib/middlewares";
import { returnFilmRollCore, returnFilmRollSchema } from "./return-film-roll-core.server";

export const returnFilmRollFn = createServerFn({ method: "POST" })
  .middleware([requireAuthMiddleware])
  .inputValidator(returnFilmRollSchema)
  .handler(async ({ data, context }) => {
    const actor = { id: context.session.user.id, name: context.session.user.name, permissions: context.authContext.permissions };
    const { activity, ...result } = await db.transaction(tx => returnFilmRollCore(tx, data, actor));
    await logActivityQuiet(activity);
    return result;
  });
