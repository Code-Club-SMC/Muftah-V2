import { useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ExpenseCategoryDetailsSheet } from "@/components/finance/expense-category-details-sheet";
import {
  useAllExpenseCategories,
  useCreateExpenseCategory,
  useUpdateExpenseCategory,
} from "@/hooks/finance/use-expense-categories";

type Category = {
  id: string;
  name: string;
  isActive: boolean;
  isArchived: boolean;
  isSystem: boolean;
  activeFieldCount: number;
};

const isHidden = (category: Category) => !category.isActive || category.isArchived;

export function ExpenseCategoriesManager() {
  const { data: categories = [], isLoading } = useAllExpenseCategories();
  const createCategory = useCreateExpenseCategory();
  const updateCategory = useUpdateExpenseCategory();

  const [newName, setNewName] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [detailsFor, setDetailsFor] = useState<Category | null>(null);

  const ordered = [...categories].sort(
    (a, b) => Number(isHidden(a)) - Number(isHidden(b)),
  );

  const addCategory = () => {
    const name = newName.trim();
    if (!name) {
      toast.error("Type a category name first");
      return;
    }
    createCategory.mutate({ data: { name } }, { onSuccess: () => setNewName("") });
  };

  const saveRename = (category: Category) => {
    const name = renameValue.trim();
    if (!name || name === category.name) {
      setRenamingId(null);
      return;
    }
    updateCategory.mutate(
      { data: { id: category.id, name } },
      {
        onSuccess: () => {
          setRenamingId(null);
          toast.success("Category renamed");
        },
      },
    );
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          addCategory();
        }}
      >
        <Input
          aria-label="New category name"
          placeholder="New category, e.g. Generator Fuel"
          value={newName}
          maxLength={50}
          onChange={(event) => setNewName(event.target.value)}
          className="rounded-none"
        />
        <Button type="submit" className="rounded-none" disabled={createCategory.isPending}>
          Add
        </Button>
      </form>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading categories...</p>
      ) : ordered.length === 0 ? (
        <p className="text-sm text-muted-foreground">No categories yet. Add your first one above.</p>
      ) : (
        <ul className="divide-y border border-border">
          {ordered.map((category) => {
            const hidden = isHidden(category);
            const renaming = renamingId === category.id;
            return (
              <li
                key={category.id}
                data-testid={`category-${category.id}`}
                className="flex flex-col gap-2 p-3 md:flex-row md:items-center md:justify-between"
              >
                {renaming ? (
                  <form
                    className="flex flex-1 gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      saveRename(category);
                    }}
                  >
                    <Input
                      aria-label={`Rename ${category.name}`}
                      autoFocus
                      value={renameValue}
                      maxLength={50}
                      onChange={(event) => setRenameValue(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") setRenamingId(null);
                      }}
                      className="rounded-none h-8"
                    />
                    <Button type="submit" size="sm" className="rounded-none" disabled={updateCategory.isPending}>
                      Save
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="rounded-none"
                      onClick={() => setRenamingId(null)}
                    >
                      Cancel
                    </Button>
                  </form>
                ) : (
                  <div className={hidden ? "text-muted-foreground" : undefined}>
                    <p className="text-sm font-semibold">{category.name}</p>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      {category.isSystem && <span>Automatic, used by purchases</span>}
                      {hidden && <Badge variant="outline">Hidden</Badge>}
                      {category.activeFieldCount > 0 && (
                        <span>
                          {category.activeFieldCount} extra detail
                          {category.activeFieldCount === 1 ? "" : "s"}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {!category.isSystem && !renaming && (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      className="rounded-none"
                      onClick={() => {
                        setRenamingId(category.id);
                        setRenameValue(category.name);
                      }}
                    >
                      Rename
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="rounded-none"
                      onClick={() => setDetailsFor(category)}
                    >
                      Extra details
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="rounded-none"
                      disabled={updateCategory.isPending}
                      onClick={() =>
                        updateCategory.mutate(
                          { data: { id: category.id, isActive: hidden } },
                          {
                            onSuccess: () =>
                              toast.success(hidden ? `${category.name} is shown again` : `${category.name} hidden`),
                          },
                        )
                      }
                    >
                      {hidden ? "Show" : "Hide"}
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <p className="text-xs text-muted-foreground">
        Hidden categories stay on old expenses but are not offered when recording a new one.
      </p>

      <ExpenseCategoryDetailsSheet
        category={detailsFor}
        onOpenChange={(open) => {
          if (!open) setDetailsFor(null);
        }}
      />
    </div>
  );
}
