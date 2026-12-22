import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createCategory: vi.fn(),
  updateCategory: vi.fn(),
  createField: vi.fn(),
  updateField: vi.fn(),
  removeField: vi.fn(),
  createOption: vi.fn(),
  removeOption: vi.fn(),
  categories: [] as unknown[],
  fields: [] as unknown[],
}));

vi.mock("@/components/custom/responsive-sheet", () => ({
  ResponsiveSheet: ({ open, title, children }: { open: boolean; title: string; children: React.ReactNode }) =>
    open ? <section aria-label={title}><h2>{title}</h2>{children}</section> : null,
}));
vi.mock("@/hooks/finance/use-expense-categories", () => {
  const mutation = (fn: () => unknown) => ({ mutate: fn, isPending: false });
  return {
    useAllExpenseCategories: () => ({ data: mocks.categories, isLoading: false }),
    useCategoryFields: () => ({ data: mocks.fields, isLoading: false }),
    useCreateExpenseCategory: () => mutation(mocks.createCategory),
    useUpdateExpenseCategory: () => mutation(mocks.updateCategory),
    useCreateCategoryField: () => mutation(mocks.createField),
    useUpdateCategoryField: () => mutation(mocks.updateField),
    useRemoveCategoryField: () => mutation(mocks.removeField),
    useCreateCategoryOption: () => mutation(mocks.createOption),
    useRemoveCategoryOption: () => mutation(mocks.removeOption),
  };
});

import { ExpenseCategoriesManager } from "@/components/finance/expense-categories-manager";
import { toDetailKey } from "@/components/finance/expense-category-details-sheet";

const category = (patch: Record<string, unknown>) => ({
  id: "fuel",
  name: "Fuel",
  isActive: true,
  isArchived: false,
  isSystem: false,
  activeFieldCount: 0,
  ...patch,
});

describe("expense categories page", () => {
  beforeEach(() => {
    for (const fn of Object.values(mocks)) if (typeof fn === "function") fn.mockReset();
    mocks.categories = [
      category({ id: "hidden", name: "Old Rent", isActive: false }),
      category({ id: "fuel", name: "Fuel", activeFieldCount: 2 }),
      category({ id: "sp", name: "Supplier Purchase", isSystem: true }),
    ];
    mocks.fields = [];
  });
  afterEach(cleanup);

  it("has no wizard steps, icon or sort order inputs", () => {
    render(<ExpenseCategoriesManager />);
    expect(screen.queryByText(/setup wizard/i)).toBeNull();
    expect(screen.queryByText(/sort order/i)).toBeNull();
    expect(screen.queryByText(/icon/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /next/i })).toBeNull();
  });

  it("adds a category with only a name when Enter is pressed", () => {
    render(<ExpenseCategoriesManager />);
    const input = screen.getByLabelText("New category name");
    fireEvent.change(input, { target: { value: "  Generator Fuel " } });
    fireEvent.submit(input.closest("form")!);
    expect(mocks.createCategory).toHaveBeenCalledWith(
      { data: { name: "Generator Fuel" } },
      expect.anything(),
    );
  });

  it("lists hidden categories last and offers Show for them", () => {
    render(<ExpenseCategoriesManager />);
    const rows = screen.getAllByRole("listitem");
    expect(within(rows[rows.length - 1]).getByText("Old Rent")).toBeTruthy();
    fireEvent.click(within(rows[rows.length - 1]).getByRole("button", { name: "Show" }));
    expect(mocks.updateCategory).toHaveBeenCalledWith(
      { data: { id: "hidden", isActive: true } },
      expect.anything(),
    );
  });

  it("locks Supplier Purchase", () => {
    render(<ExpenseCategoriesManager />);
    const row = screen.getByTestId("category-sp");
    expect(within(row).getByText(/automatic, used by purchases/i)).toBeTruthy();
    expect(within(row).queryAllByRole("button")).toHaveLength(0);
  });

  it("renames in place", () => {
    render(<ExpenseCategoriesManager />);
    const row = screen.getByTestId("category-fuel");
    expect(within(row).getByText("2 extra details")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Rename" }));
    const input = within(row).getByLabelText("Rename Fuel");
    fireEvent.change(input, { target: { value: "Bike Fuel" } });
    fireEvent.submit(input.closest("form")!);
    expect(mocks.updateCategory).toHaveBeenCalledWith(
      { data: { id: "fuel", name: "Bike Fuel" } },
      expect.anything(),
    );
  });

  it("opens extra details and adds a detail with label, type and required only", () => {
    mocks.fields = [
      {
        id: "f1",
        label: "Vehicle",
        fieldType: "select",
        isRequired: true,
        isActive: true,
        options: [
          { id: "o1", label: "Van", isActive: true },
          { id: "o2", label: "Old Car", isActive: false },
        ],
      },
      { id: "f2", label: "Removed", fieldType: "text", isRequired: false, isActive: false, options: [] },
    ];
    render(<ExpenseCategoriesManager />);
    fireEvent.click(within(screen.getByTestId("category-fuel")).getByRole("button", { name: "Extra details" }));

    const panel = screen.getByRole("region", { name: "Extra details: Fuel" });
    expect(within(panel).getByText("Vehicle")).toBeTruthy();
    expect(within(panel).getByText("Van")).toBeTruthy();
    expect(within(panel).queryByText("Old Car")).toBeNull();
    expect(within(panel).queryByText("Removed")).toBeNull();

    const input = within(panel).getByLabelText("Detail name");
    fireEvent.change(input, { target: { value: "Litres" } });
    fireEvent.submit(input.closest("form")!);
    expect(mocks.createField).toHaveBeenCalledWith(
      {
        data: {
          categoryId: "fuel",
          key: "litres",
          label: "Litres",
          fieldType: "text",
          isRequired: false,
          sortOrder: 0,
        },
      },
      expect.anything(),
    );

    const choice = within(panel).getByLabelText("New choice for Vehicle");
    fireEvent.change(choice, { target: { value: "Bike 1" } });
    fireEvent.submit(choice.closest("form")!);
    expect(mocks.createOption).toHaveBeenCalledWith(
      { data: { fieldId: "f1", value: "bike 1", label: "Bike 1", sortOrder: 0 } },
      expect.anything(),
    );
  });

  it("makes valid internal keys from any label", () => {
    expect(toDetailKey("Meter Reading (km)")).toBe("meter_reading_km");
    expect(toDetailKey("2nd meter")).toBe("d_2nd_meter");
    expect(toDetailKey("پٹرول")).toMatch(/^detail_[a-z0-9]+$/);
  });
});
