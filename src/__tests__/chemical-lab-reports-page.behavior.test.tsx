import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChemicalLabReportsContainer } from "@/components/inventory/lab-reports/chemical-lab-reports-container";
import { navigations } from "@/lib/constants";
import { canAccessPath, getAccessibleNavigationItems } from "@/lib/rbac";

const LAB = ["inventory.lab-reports.view", "inventory.lab-reports.manage"];
const mocks = vi.hoisted(() => ({ permissions: [] as string[] }));
vi.mock("@/hooks/use-viewer-access", () => ({
  useViewerAccess: () => ({ data: { permissions: mocks.permissions } }),
}));
vi.mock("@/hooks/inventory/use-lab-reports", () => ({
  useLabReportChemicals: () => ({
    data: [
      { id: "a", name: "Acid", purchaseCount: 1, missingPurchaseCount: 0, reportCount: 1 },
      { id: "s", name: "Soda", purchaseCount: 1, missingPurchaseCount: 1, reportCount: 0 },
    ],
    isPending: false,
    error: null,
  }),
  useLabReports: () => ({ data: [], isSuccess: true }),
  useChemicalReportPurchases: (chemicalId: string) => ({
    data: chemicalId
      ? [
          {
            purchaseId: "p",
            chemicalId,
            supplierName: "Supplier",
            purchaseDate: "2026-12-01",
            quantity: "10",
            unit: "kg",
            reportCount: 0,
            voidedAt: null,
          },
        ]
      : [],
  }),
  useCreateLabReport: () => ({ mutate: vi.fn() }),
  useUpdateLabReport: () => ({ mutate: vi.fn() }),
  useDeleteLabReport: () => ({ mutate: vi.fn() }),
}));

beforeEach(() => {
  mocks.permissions = LAB;
});
afterEach(cleanup);

describe("chemical lab reports page", () => {
  it("opens only the lab reports page for lab staff", () => {
    expect(canAccessPath("/inventory/lab-reports", LAB)).toBe(true);
    for (const path of [
      "/inventory/warehouses",
      "/inventory/factory-floor",
      "/inventory/item/chemical/c",
      "/suppliers",
      "/manufacturing/qc",
      "/dashboard",
    ])
      expect(canAccessPath(path, LAB)).toBe(false);
    const groups = getAccessibleNavigationItems(navigations, LAB);
    expect(groups.flatMap((g) => g.items ?? []).map((i) => i.url)).toEqual([
      "/inventory/lab-reports",
    ]);
  });

  it("keeps the page open to people with full inventory access", () => {
    expect(canAccessPath("/inventory/lab-reports", ["inventory.view"])).toBe(true);
    expect(canAccessPath("/inventory/lab-reports", ["operator.view"])).toBe(false);
  });

  it("lists missing reports first and lets lab staff add one", () => {
    render(<ChemicalLabReportsContainer />);
    const names = screen
      .getAllByRole("button")
      .map((button) => button.textContent ?? "");
    expect(names[0]).toContain("Soda");
    fireEvent.click(screen.getByRole("button", { name: /Soda/ }));
    const panel = screen.getByRole("dialog", { name: "Soda" });
    expect(within(panel).getByRole("button", { name: "Create report" })).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: /Soda/ })).toBeTruthy();
  });

  it("does not offer changes to people who can only view", () => {
    mocks.permissions = ["inventory.lab-reports.view"];
    render(<ChemicalLabReportsContainer />);
    fireEvent.click(screen.getByRole("button", { name: /Soda/ }));
    expect(screen.getByText("Report missing")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create report" })).toBeNull();
  });
});
