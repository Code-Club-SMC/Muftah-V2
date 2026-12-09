import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(`src/server-functions/${path}`, "utf8");

describe("leftover guards in other flows", () => {
  it("refuses to fail a batch that holds leftover received from another batch", () => {
    const source = read("manufacturing/mixing/fail-mixing-run-fn.ts");
    expect(source).toContain("leftoverFor(tx, run.id)).receivedQty.gt(0)");
    expect(source).toContain("This batch received leftover from another batch. Undo that move first, or complete the batch.");
    expect(source.indexOf("receivedQty.gt(0)")).toBeLessThan(source.indexOf('status: "failed"'));
  });

  it("prices old-style packing jobs with the shared cost split that includes received cost", () => {
    const source = read("manufacturing/packaging/create-packaging-allocation-fn.ts");
    expect(source).toContain("await chemicalShare(tx, mixingRun,");
    expect(source).not.toMatch(/allocatedBulkQuantity \/ actualBulkProduced/);
  });
});
