import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DiscountGroupDialog } from "@/components/sales/discount-groups/discount-group-dialog";
import type { DiscountGroup } from "@/lib/sales/discount-groups";

const mocks = vi.hoisted(() => ({ preview: vi.fn(), create: vi.fn(), update: vi.fn() }));

vi.mock("@/server-functions/sales/discount-groups-fn", () => ({
  getDiscountGroupsFn: vi.fn(),
  previewDiscountGroupFn: mocks.preview,
  createDiscountGroupFn: mocks.create,
  updateDiscountGroupFn: mocks.update,
  deleteDiscountGroupFn: vi.fn(),
}));
vi.mock("@/server-functions/sales/discount-rules-fn", () => ({}));
vi.mock("@/hooks/sales/use-discount-rules", () => ({ discountKeys: { all: ["discount-rules"] } }));
vi.mock("@/server-functions/sales/sales-config-fn", () => ({
  getRecipesFn: vi.fn().mockImplementation(async () => [{ id: "chips", name: "Chips 50g", containersPerCarton: 10 }]),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const punjab: DiscountGroup = {
  id: "g1", name: "Punjab", members: [{ id: "ali", name: "Ali" }], rules: [{ recipeId: "chips", quantityThreshold: 10, freeUnits: 1 }],
};
const onSaved = vi.fn();
const mount = (group: DiscountGroup | null) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DiscountGroupDialog group={group} groups={[punjab]} distributors={[{ id: "ali", name: "Ali" }, { id: "khan", name: "Khan" }]} onClose={vi.fn()} onSaved={onSaved} />
    </QueryClientProvider>,
  );
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  onSaved.mockReset();
  mocks.preview.mockReset().mockResolvedValue([
    { customerId: "khan", customerName: "Khan", recipeId: "chips", recipeName: "Chips 50g", from: "Buy 20 get 1", to: "Buy 10 get 1" },
  ]);
  mocks.create.mockReset().mockResolvedValue({ id: "g2" });
  mocks.update.mockReset().mockResolvedValue({ id: "g1" });
});
afterEach(cleanup);

it("shows what changes for each distributor, then creates the group", async () => {
  mount(null);
  await screen.findByRole("option", { name: "Chips 50g" });
  screen.getByText("Also in Punjab");
  expect(button("Create group").disabled).toBe(true);
  type("Group name", " Sindh ");
  fireEvent.click(screen.getByRole("checkbox", { name: "Khan" }));
  type("Recipe to add", "chips");
  type("Buy quantity to add", "10");
  type("Free quantity to add", "1");
  fireEvent.click(button("Add"));
  await screen.findByText("Buy 20 get 1 → Buy 10 get 1");
  fireEvent.click(button("Create group"));
  await waitFor(() => expect(mocks.create).toHaveBeenCalledWith({
    data: {
      name: "Sindh", memberIds: ["khan"], rules: [{ recipeId: "chips", quantityThreshold: 10, freeUnits: 1 }],
      changes: [{ customerId: "khan", recipeId: "chips", from: "Buy 20 get 1", to: "Buy 10 get 1" }],
    },
  }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("g2"));
});

it("blocks saving a bad quantity or a clash with another group", async () => {
  mocks.preview.mockRejectedValue(new Error("Ali can't be in both groups."));
  mount(punjab);
  await screen.findByText("Ali can't be in both groups.");
  expect(button("Save group").disabled).toBe(true);
  type("Chips 50g buy quantity", "0");
  screen.getByText("Enter every buy and free quantity as a whole number above zero.");
  expect(button("Save group").disabled).toBe(true);
});
