import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(`src/server-functions/${path}`, "utf8");

// Activity must be written only after the database change commits (spec rule 20).
describe("activity is logged after commit", () => {
  it.each([
    ["manufacturing/packaging/move-leftover-core.server.ts", "manufacturing/packaging/move-leftover-fn.ts"],
    ["manufacturing/mixing/edit-batch-produced-core.server.ts", "manufacturing/mixing/edit-batch-produced-fn.ts"],
  ])("%s returns activity and %s logs it after the transaction", (core, fn) => {
    expect(read(core)).not.toContain("logActivity");
    const source = read(fn);
    expect(source).toContain("logActivityQuiet");
    expect(source.indexOf("await db.transaction")).toBeLessThan(source.indexOf("logActivityQuiet)"));
  });
});
