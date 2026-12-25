import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ permissions: [] as string[], mutate: vi.fn() }));
vi.mock("@/hooks/use-viewer-access", () => ({ useViewerAccess: () => ({ data: { permissions: state.permissions } }) }));
vi.mock("@/hooks/sales/use-sales-settings", () => ({
  useSalesSettings: () => ({ data: { companyNtn: "1234567-8" }, isLoading: false, error: null, refetch: vi.fn() }),
  useUpdateSalesSettings: () => ({ mutate: state.mutate, reset: vi.fn(), isPending: false, error: null }),
}));

import { CompanyDetailsSettings } from "@/components/sales/company-details-settings";
import { DistributorInvoiceView, type DistributorInvoiceData } from "@/components/sales/distributor-invoice";
import { RetailerInvoiceView, type RetailerInvoiceData } from "@/components/sales/retailer-invoice";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  state.mutate.mockReset();
});

const distributor: DistributorInvoiceData = {
  companyName: "IIPL", docType: "Sales Estimate",
  party: { name: "A", address: "B", city: "C", tel: "1", mob: "" },
  date: "01-Dec-2026", estNo: 1, docNo: 1, pvNo: 1, mBillNo: 1, transporter: "", biltyNo: "",
  items: [], dispDate: "", freight: 0, previousBalance: 0,
};
const retailer: RetailerInvoiceData = {
  invoiceNo: 1, date: "01-Dec-2026", saleType: "Retail",
  customer: { name: "A", completeAddress: "B", phoneNumber: "1" },
  items: [], cgstRate: 0, sgstRate: 0,
};

describe.each([
  ["distributor", (companyNtn: string | null) => <DistributorInvoiceView invoice={{ ...distributor, companyNtn }} />],
  ["retailer", (companyNtn: string | null) => <RetailerInvoiceView invoice={{ ...retailer, companyNtn }} />],
])("company NTN on the %s invoice", (_name, view) => {
  it.each([["1234567-8", true], [null, false]])("with NTN %s", (ntn, shown) => {
    const write = vi.fn();
    vi.spyOn(window, "open").mockReturnValue({ document: { write, close: vi.fn() }, focus: vi.fn(), print: vi.fn() } as never);
    render(view(ntn));
    expect(!!screen.queryByText("NTN: 1234567-8")).toBe(shown);
    fireEvent.click(screen.getByRole("button", { name: /print/i }));
    expect(write.mock.calls[0][0].includes("NTN:")).toBe(shown);
  });
});

describe("company NTN setting", () => {
  it("saves a trimmed number and refuses unsafe characters", () => {
    state.permissions = ["sales.config.view", "sales.config.manage"];
    render(<CompanyDetailsSettings />);
    const input = screen.getByLabelText("Company NTN");
    const button = screen.getByRole("button", { name: "Save" });
    fireEvent.change(input, { target: { value: "<b>1</b>" } });
    expect(button).toHaveProperty("disabled", true);
    fireEvent.change(input, { target: { value: " 7654321-0 " } });
    fireEvent.click(button);
    expect(state.mutate.mock.calls[0][0]).toEqual({ companyNtn: "7654321-0" });
  });
  it("is read-only without the manage permission", () => {
    state.permissions = ["sales.config.view"];
    render(<CompanyDetailsSettings />);
    expect(screen.getByLabelText("Company NTN")).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });
});
