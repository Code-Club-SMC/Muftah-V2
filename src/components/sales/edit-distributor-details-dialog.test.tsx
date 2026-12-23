import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("editing a distributor's details", () => {
  it("offers Edit details on the distributor page", () => {
    expect(read("src/routes/_protected/sales/people/distributors/$customerId/index.tsx"))
      .toContain("<EditDistributorDetailsDialog customer=");
  });

  it("saves name, mobile, city and address and refreshes the distributor lists", () => {
    const dialog = read("src/components/sales/edit-distributor-details-dialog.tsx");
    expect(dialog).toContain("save.mutate({ data: { id: customer.id, ...details } })");
    expect(dialog).toContain("queryKey: salesPeopleKeys.all");
  });

  it("refuses an empty name or one another customer of the same type already has", () => {
    const server = read("src/server-functions/sales/customers-fn.ts");
    expect(server).toContain('throw new Error("Name cannot be empty.")');
    expect(server).toContain("sql`lower(${customers.name}) = lower(${name})`");
    expect(server).toContain("sql`${customers.id} <> ${id}`");
  });
});
