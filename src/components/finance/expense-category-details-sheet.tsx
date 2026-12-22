import { useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";

import { ResponsiveSheet } from "@/components/custom/responsive-sheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useCategoryFields,
  useCreateCategoryField,
  useCreateCategoryOption,
  useRemoveCategoryField,
  useRemoveCategoryOption,
  useUpdateCategoryField,
} from "@/hooks/finance/use-expense-categories";

const detailTypes = [
  { value: "text", label: "Text" },
  { value: "textarea", label: "Long text" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date" },
  { value: "select", label: "Dropdown" },
  { value: "boolean", label: "Yes / No" },
] as const;

type DetailType = (typeof detailTypes)[number]["value"];

const typeLabel = (value: string) =>
  detailTypes.find((type) => type.value === value)?.label ?? value;

/** Internal key the expense form stores answers under; people never see it. */
export const toDetailKey = (label: string) => {
  const key = label
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s_]/g, "")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!key) return `detail_${Date.now().toString(36)}`;
  return /^[a-z]/.test(key) ? key : `d_${key}`;
};

type Props = {
  category: { id: string; name: string } | null;
  onOpenChange: (open: boolean) => void;
};

export function ExpenseCategoryDetailsSheet({ category, onOpenChange }: Props) {
  const { data: fields = [], isLoading } = useCategoryFields(category?.id ?? null);
  const createField = useCreateCategoryField();
  const updateField = useUpdateCategoryField();
  const removeField = useRemoveCategoryField();

  const [label, setLabel] = useState("");
  const [type, setType] = useState<DetailType>("text");
  const [required, setRequired] = useState(false);

  const activeFields = fields.filter((field) => field.isActive);

  const addDetail = () => {
    if (!category) return;
    const trimmed = label.trim();
    if (!trimmed) {
      toast.error("Type a name for the detail first");
      return;
    }
    createField.mutate(
      {
        data: {
          categoryId: category.id,
          key: toDetailKey(trimmed),
          label: trimmed,
          fieldType: type,
          isRequired: required,
          sortOrder: 0,
        },
      },
      {
        onSuccess: () => {
          setLabel("");
          setType("text");
          setRequired(false);
        },
      },
    );
  };

  return (
    <ResponsiveSheet
      open={!!category}
      onOpenChange={onOpenChange}
      title={`Extra details: ${category?.name ?? ""}`}
      description="Extra questions asked when someone records an expense in this category. Example: Litres and Vehicle for Fuel."
    >
      <div className="space-y-6">
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading...</p>
        ) : activeFields.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No extra details. Expenses in this category only ask for the usual amount, date and note.
          </p>
        ) : (
          <ul className="divide-y border border-border">
            {activeFields.map((field) => (
              <li key={field.id} className="space-y-2 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold">{field.label}</p>
                    <p className="text-xs text-muted-foreground">{typeLabel(field.fieldType)}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="flex items-center gap-2">
                      <Checkbox
                        id={`required-${field.id}`}
                        checked={field.isRequired}
                        onCheckedChange={(checked) =>
                          updateField.mutate({ data: { id: field.id, isRequired: Boolean(checked) } })
                        }
                      />
                      <Label htmlFor={`required-${field.id}`} className="text-xs">
                        Required
                      </Label>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="rounded-none text-destructive"
                      disabled={removeField.isPending}
                      onClick={() => removeField.mutate({ data: { id: field.id } })}
                    >
                      Remove
                    </Button>
                  </div>
                </div>
                {field.fieldType === "select" && (
                  <DropdownChoices
                    fieldId={field.id}
                    fieldLabel={field.label}
                    options={field.options.filter((option) => option.isActive)}
                  />
                )}
              </li>
            ))}
          </ul>
        )}

        <form
          className="space-y-3 border border-border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            addDetail();
          }}
        >
          <p className="text-sm font-semibold">Add a detail</p>
          <div className="grid gap-2 sm:grid-cols-[1fr_10rem]">
            <Input
              aria-label="Detail name"
              placeholder="e.g. Litres"
              value={label}
              maxLength={100}
              onChange={(event) => setLabel(event.target.value)}
              className="rounded-none"
            />
            <Select value={type} onValueChange={(value: DetailType) => setType(value)}>
              <SelectTrigger aria-label="Detail type" className="rounded-none">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="rounded-none">
                {detailTypes.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Checkbox
                id="new-detail-required"
                checked={required}
                onCheckedChange={(checked) => setRequired(Boolean(checked))}
              />
              <Label htmlFor="new-detail-required" className="text-sm">
                Required
              </Label>
            </div>
            <Button type="submit" className="rounded-none" disabled={createField.isPending}>
              Add detail
            </Button>
          </div>
          {type === "select" && (
            <p className="text-xs text-muted-foreground">
              After adding it, type its choices (e.g. Bike 1, Van) under it.
            </p>
          )}
        </form>
      </div>
    </ResponsiveSheet>
  );
}

function DropdownChoices({
  fieldId,
  fieldLabel,
  options,
}: {
  fieldId: string;
  fieldLabel: string;
  options: { id: string; label: string }[];
}) {
  const createOption = useCreateCategoryOption();
  const removeOption = useRemoveCategoryOption();
  const [choice, setChoice] = useState("");

  const addChoice = () => {
    const trimmed = choice.trim();
    if (!trimmed) return;
    createOption.mutate(
      { data: { fieldId, value: trimmed.toLowerCase(), label: trimmed, sortOrder: 0 } },
      { onSuccess: () => setChoice("") },
    );
  };

  return (
    <div className="space-y-2 pl-2">
      <div className="flex flex-wrap gap-1">
        {options.length === 0 ? (
          <span className="text-xs text-muted-foreground">No choices yet. Add at least one.</span>
        ) : (
          options.map((option) => (
            <Badge key={option.id} variant="outline" className="gap-1 rounded-none">
              {option.label}
              <button
                type="button"
                aria-label={`Remove ${option.label}`}
                onClick={() => removeOption.mutate({ data: { id: option.id } })}
              >
                <X className="size-3" />
              </button>
            </Badge>
          ))
        )}
      </div>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          addChoice();
        }}
      >
        <Input
          aria-label={`New choice for ${fieldLabel}`}
          placeholder="Add a choice"
          value={choice}
          maxLength={100}
          onChange={(event) => setChoice(event.target.value)}
          className="rounded-none h-8"
        />
        <Button type="submit" size="sm" variant="outline" className="rounded-none" disabled={createOption.isPending}>
          Add
        </Button>
      </form>
    </div>
  );
}
