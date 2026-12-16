import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RecipeRatesTab } from "@/components/sales/recipe-rates/recipe-rates-tab";

const mocks = vi.hoisted(() => ({
  permissions: ["*"] as string[],
  groups: vi.fn(),
  preview: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  rates: vi.fn(),
  saveRate: vi.fn(),
}));

vi.mock("@/hooks/use-viewer-access", () => ({
  useViewerAccess: () => ({ data: { permissions: mocks.permissions } }),
}));
vi.mock("@/server-functions/sales/rate-groups-fn", () => ({
  getRateGroupsFn: mocks.groups,
  previewRateGroupFn: mocks.preview,
  createRateGroupFn: mocks.create,
  updateRateGroupFn: mocks.update,
  deleteRateGroupFn: mocks.remove,
}));
vi.mock("@/server-functions/sales/entity-recipe-rates-fn", () => ({
  getEntityRecipeRatesFn: vi.fn(),
  getEntityRecipeRatesForEntityFn: mocks.rates,
  getRecipeRatesForEntityFn: vi.fn(),
  upsertEntityRecipeRateFn: mocks.saveRate,
  deleteEntityRecipeRateFn: vi.fn(),
}));
vi.mock("@/server-functions/sales/sales-config-fn", () => ({
  getCustomersByTypeFn: vi.fn().mockImplementation(async () => ({
    data: [{ id: "ali", name: "Ali" }, { id: "bilal", name: "Bilal" }, { id: "khan", name: "Khan" }, { id: "omar", name: "Omar" }],
  })),
  getOrderBookersFn: vi.fn().mockImplementation(async () => []),
  getRecipesFn: vi.fn().mockImplementation(async () => [
    { id: "chips", name: "Chips 50g", containersPerCarton: 10, product: { id: "p", name: "Chips" } },
  ]),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

let client: QueryClient;

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.mocked(toast.success).mockClear();
  mocks.permissions = ["*"];
  mocks.groups.mockReset().mockResolvedValue([
    { id: "g1", name: "Punjab", members: [{ id: "ali", name: "Ali" }, { id: "bilal", name: "Bilal" }], rateCount: 1 },
  ]);
  mocks.preview.mockReset().mockResolvedValue([
    { customerId: "khan", customerName: "Khan", recipeId: "chips", recipeName: "Chips 50g", from: "4100.00", to: "4000.00" },
    { customerId: "khan", customerName: "Khan", recipeId: "nimko", recipeName: "Nimko", from: "900.00", to: null },
  ]);
  mocks.create.mockReset().mockResolvedValue({ id: "g2" });
  mocks.update.mockReset().mockResolvedValue({ id: "g1" });
  mocks.remove.mockReset().mockResolvedValue({ success: true });
  mocks.rates.mockReset().mockResolvedValue([{ id: "r1", recipeId: "chips", pricePerCarton: "4000.00" }]);
  mocks.saveRate.mockReset().mockResolvedValue({ success: true });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><RecipeRatesTab /></QueryClientProvider>);
});

afterEach(() => {
  cleanup();
  client.clear();
});

async function choose(trigger: HTMLElement, option: string) {
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.keyDown(await screen.findByRole("option", { name: option }), { key: "Enter" });
}

async function pickDistributor(option: string) {
  await choose(screen.getAllByRole("combobox")[0], "Distributor");
  const picker = await screen.findByRole("combobox", { name: "Distributor or group" });
  await waitFor(() => expect((picker as HTMLButtonElement).disabled).toBe(false));
  await choose(picker, option);
}

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

it("opens the shared list for a grouped distributor and saves the rate on the group", async () => {
  await pickDistributor("Ali · Punjab");
  await screen.findByText("Ali shares these rates with Bilal. A change here applies to all of them.");
  await waitFor(() => expect(mocks.rates).toHaveBeenCalledWith({ data: { entityType: "distributor_group", entityId: "g1" } }));

  fireEvent.click(await screen.findByRole("button", { name: /^Chips/ }));
  const row = (await screen.findByText("Chips 50g")).closest("div.flex") as HTMLElement;
  fireEvent.click(within(row).getByRole("button"));
  const price = screen.getByLabelText("Price per carton");
  fireEvent.change(price, { target: { value: "4200" } });
  fireEvent.keyDown(price, { key: "Enter" });
  await waitFor(() => expect(mocks.saveRate.mock.calls[0]?.[0]).toEqual({
    data: { entityType: "distributor_group", entityId: "g1", recipeId: "chips", pricePerCarton: 4200 },
  }));
});

it("opens an ungrouped distributor's own list", async () => {
  await pickDistributor("Khan");
  await waitFor(() => expect(mocks.rates).toHaveBeenCalledWith({ data: { entityType: "distributor", entityId: "khan" } }));
  expect(screen.queryByRole("button", { name: "Edit group" })).toBeNull();
});

it("shows price changes before creating, and blocks members of other groups", async () => {
  await choose(screen.getAllByRole("combobox")[0], "Distributor");
  const open = await screen.findByRole("button", { name: "New group" });
  await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(open);

  expect((screen.getByRole("checkbox", { name: "Ali" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getAllByText("In Punjab")).toHaveLength(2);
  expect(button("Create group").disabled).toBe(true);

  fireEvent.change(screen.getByLabelText("Group name"), { target: { value: " Sindh " } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Omar" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Khan" }));
  screen.getByText("Pick which distributor's prices to start with.");
  fireEvent.change(screen.getByLabelText("Start with prices from"), { target: { value: "omar" } });

  await screen.findByText("PKR 4,100 to PKR 4,000");
  screen.getByText("PKR 900 removed");
  expect(mocks.preview).toHaveBeenCalledWith({ data: { sourceCustomerId: "omar", addIds: ["khan", "omar"] } });

  fireEvent.click(button("Create group"));
  await waitFor(() => expect(mocks.create).toHaveBeenCalledWith({
    data: {
      name: "Sindh", memberIds: ["khan", "omar"], sourceCustomerId: "omar",
      changes: [
        { customerId: "khan", recipeId: "chips", from: "4100.00", to: "4000.00" },
        { customerId: "khan", recipeId: "nimko", from: "900.00", to: null },
      ],
    },
  }));
});

it("edits members, and shows a fresh preview when prices changed", async () => {
  await pickDistributor("Punjab (2)");
  fireEvent.click(await screen.findByRole("button", { name: "Edit group" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Bilal" }));
  screen.getByText("Bilal will leave the group and keep their current prices.");
  fireEvent.click(screen.getByRole("checkbox", { name: "Khan" }));
  await screen.findByText("PKR 4,100 to PKR 4,000");

  mocks.update.mockRejectedValueOnce(new Error("Prices changed since you checked. Look at the list again."));
  mocks.preview.mockResolvedValue([]);
  fireEvent.click(button("Save group"));
  await screen.findByText("Prices changed since you checked. Look at the list again.");
  await screen.findByText("No prices will change.");

  fireEvent.click(button("Save group"));
  await waitFor(() => expect(mocks.update).toHaveBeenLastCalledWith({
    data: { id: "g1", name: "Punjab", addIds: ["khan"], removeIds: ["bilal"], changes: [] },
  }));
});

it("asks before deleting a group", async () => {
  await pickDistributor("Punjab (2)");
  fireEvent.click(await screen.findByRole("button", { name: "Delete group" }));
  screen.getByText("Members keep their current prices but will no longer change together.");
  expect(mocks.remove).not.toHaveBeenCalled();
  fireEvent.click(button("Delete"));
  await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith({ data: { id: "g1" } }));
});

// Rates that refresh slower than the groups, so the panel is gone before the save finishes.
const slowRates = () =>
  mocks.rates.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve([]), 50)));

it("still confirms when the opened distributor leaves the group", async () => {
  await pickDistributor("Ali · Punjab");
  fireEvent.click(await screen.findByRole("button", { name: "Edit group" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Ali" }));
  slowRates();
  mocks.groups.mockResolvedValue([{ id: "g1", name: "Punjab", members: [{ id: "bilal", name: "Bilal" }], rateCount: 1 }]);
  fireEvent.click(button("Save group"));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Rate group saved"));
});

it("still confirms when the deleted group is gone from the list", async () => {
  await pickDistributor("Punjab (2)");
  fireEvent.click(await screen.findByRole("button", { name: "Delete group" }));
  slowRates();
  mocks.groups.mockResolvedValue([]);
  fireEvent.click(button("Delete"));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Rate group deleted"));
  await screen.findByText("Select a distributor or group to configure rates.");
});

it("hides the group buttons from a view-only user", async () => {
  mocks.permissions = ["sales.config.view", "sales.view"];
  await pickDistributor("Punjab (2)");
  await screen.findByText("Members: Ali and Bilal. A change here applies to all of them.");
  for (const name of ["New group", "Edit group", "Delete group"]) {
    expect(screen.queryByRole("button", { name })).toBeNull();
  }
});
