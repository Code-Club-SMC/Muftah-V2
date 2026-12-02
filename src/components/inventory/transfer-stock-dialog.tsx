import { useForm, useStore } from "@tanstack/react-form";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Loader2, ArrowRightLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { getMaterialsFn } from "@/server-functions/inventory/get-materials-fn";
import { getProductsFn } from "@/server-functions/inventory/get-products-fn";
import { ResponsiveDialog } from "../custom/responsive-dialog";
import { Button } from "../ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "../ui/field";
import { Input } from "../ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Textarea } from "../ui/textarea";
import { useTransferStock } from "@/hooks/stock/use-transfer-stock";
import { useMaterialLots } from "@/hooks/stock/use-material-lots";
import { LotPicker, lotPicksValid } from "./lot-picker";
import type { LotPick } from "@/lib/inventory/material-lots";

import { type Warehouse } from "@/lib/types";
import { Badge } from "../ui/badge";
import { transferStockSchema } from "@/lib/validators/validators";
import { packagingUnit } from "@/lib/inventory/material-units";

type CartonStats = {
  total: number;
  complete: number;
  partial: number;
  totalPacks: number;
};

interface TransferStockDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  warehouses: Warehouse[];
  cartonStats?: CartonStats;
  defaultValues?: {
    fromWarehouseId?: string;
    toWarehouseId?: string;
    materialType?: "chemical" | "packaging" | "finished";
    materialId?: string;
    quantity?: string;
  };
}

export const TransferStockDialog = ({
  open,
  onOpenChange,
  warehouses,
  cartonStats,
  defaultValues,
}: TransferStockDialogProps) => {
  const [materialType, setMaterialType] = useState<
    "chemical" | "packaging" | "finished"
  >(defaultValues?.materialType || "chemical");

  const { data: materials } = useSuspenseQuery({
    queryKey: ["materials"],
    queryFn: getMaterialsFn,
  });

  const { data: products } = useSuspenseQuery({
    queryKey: ["products"],
    queryFn: getProductsFn,
  });

  const mutate = useTransferStock();
  const [pickState, setPickState] = useState<{ key: string; picks: LotPick[] }>({ key: "", picks: [] });

  const form = useForm({
    defaultValues: {
      fromWarehouseId: defaultValues?.fromWarehouseId || "",
      toWarehouseId: defaultValues?.toWarehouseId || "",
      materialType: defaultValues?.materialType || "chemical",
      materialId: defaultValues?.materialId || "",
      quantity: defaultValues?.quantity || "0",
      looseUnits: "0",
      notes: "",
    },
    validators: {
      onSubmit: transferStockSchema,
    },
    onSubmit: async ({ value }) => {
      await mutate.mutateAsync(
        {
          data: {
            ...value,
            lotPicks: value.materialType === "finished" ? undefined : lotPicks,
          },
        },
        {
          onSuccess: () => {
            onOpenChange(false);
            form.reset();
          },
        },
      );
    },
  });

  const availableMaterials =
    materialType === "chemical"
      ? materials.chemicals
      : materialType === "packaging"
        ? materials.packagings
        : products.flatMap((p) => p.recipes);

  const fromWarehouseId = useStore(form.store, (s) => s.values.fromWarehouseId);
  const materialId = useStore(form.store, (s) => s.values.materialId);
  const quantity = useStore(form.store, (s) => s.values.quantity);
  const isRaw = materialType !== "finished";
  const lots = useMaterialLots(
    fromWarehouseId || undefined,
    isRaw ? materialType : "chemical",
    isRaw ? [materialId] : [],
  );
  // Picks belong to one store, item and quantity; they start over when any of them changes.
  const pickKey = [fromWarehouseId, materialType, materialId, quantity].join("|");
  const lotPicks = pickState.key === pickKey ? pickState.picks : [];
  const setLotPicks = (picks: LotPick[]) => setPickState({ key: pickKey, picks });
  // A finished product with no cartons moves as loose packs only.
  const selectedRecipe = !isRaw
    ? (availableMaterials as { id: string; containersPerCarton?: number | null; cartonPackagingId?: string | null }[])
        .find((m) => m.id === materialId)
    : undefined;
  const finishedLooseOnly = !!selectedRecipe &&
    !(selectedRecipe.cartonPackagingId && Number(selectedRecipe.containersPerCarton ?? 0) > 0);
  useEffect(() => {
    if (finishedLooseOnly) form.setFieldValue("quantity", "0");
  }, [finishedLooseOnly, form]);
  const selectedMaterial = isRaw
    ? (
        availableMaterials as {
          id: string;
          name: string;
          unit?: string;
          measuredInKg?: boolean | null;
        }[]
      ).find((m) => m.id === materialId)
    : undefined;
  const lotUnit =
    materialType === "packaging"
      ? packagingUnit(selectedMaterial)
      : (selectedMaterial?.unit ?? "kg");
  const materialLots = lots.data?.[materialId] ?? [];
  const showLotPicker =
    !!selectedMaterial && !!lots.data && Number(quantity) > 0;
  const lotsReady =
    !isRaw ||
    (showLotPicker &&
      lotPicksValid(quantity, lotPicks, materialLots, selectedMaterial.name, lotUnit));

  return (
    <ResponsiveDialog
      title="Transfer Stock"
      description="Move materials or finished goods between warehouses"
      open={open}
      className="min-w-[600px]"
      onOpenChange={onOpenChange}
      icon={ArrowRightLeft}
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          form.handleSubmit();
        }}
      >
        <FieldGroup>
          {/* From Warehouse */}
          <form.Field name="fromWarehouseId">
            {(field) => (
              <Field>
                <FieldLabel>From Warehouse</FieldLabel>
                <Select
                  value={field.state.value}
                  onValueChange={(value) => field.handleChange(value)}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select source" />
                  </SelectTrigger>
                  <SelectContent>
                    {warehouses.map((w) => (
                      <SelectItem key={w.id} value={w.id}>
                        <div className="flex items-center gap-2">
                          {w.name}
                          {!w.isActive && (
                            <Badge
                              variant="outline"
                              className="text-[10px] h-4 px-1 text-muted-foreground"
                            >
                              Inactive
                            </Badge>
                          )}
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldError errors={field.state.meta.errors} />
              </Field>
            )}
          </form.Field>

          {/* To Warehouse */}
          <form.Field name="toWarehouseId">
            {(field) => (
              <Field>
                <FieldLabel>To Warehouse</FieldLabel>
                <Select
                  value={field.state.value}
                  onValueChange={(value) => field.handleChange(value)}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select destination" />
                  </SelectTrigger>
                  <SelectContent>
                    {warehouses
                      .filter(
                        (w) =>
                          w.isActive &&
                          w.id !== form.getFieldValue("fromWarehouseId"),
                      )
                      .map((w) => (
                        <SelectItem key={w.id} value={w.id}>
                          {w.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
                <FieldError errors={field.state.meta.errors} />
              </Field>
            )}
          </form.Field>

          {/* Material Type */}
          <form.Field name="materialType">
            {(field) => (
              <Field>
                <FieldLabel>Material Type</FieldLabel>
                <Select
                  value={field.state.value}
                  onValueChange={(value) => {
                    const typedValue = value as
                      | "chemical"
                      | "packaging"
                      | "finished";
                    field.handleChange(typedValue);
                    setMaterialType(typedValue);
                    form.setFieldValue("materialId", "");
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="chemical">Raw Material</SelectItem>
                    <SelectItem value="packaging">Packaging</SelectItem>
                    <SelectItem value="finished">Finished Goods</SelectItem>
                  </SelectContent>
                </Select>
                <FieldError errors={field.state.meta.errors} />
              </Field>
            )}
          </form.Field>

          {/* Material Selection */}
          <form.Field name="materialId">
            {(field) => (
              <Field>
                <FieldLabel>
                  {materialType === "finished" ? "Recipe" : "Material"}
                </FieldLabel>
                <Select
                  value={field.state.value}
                  onValueChange={(value) => field.handleChange(value)}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select material" />
                  </SelectTrigger>
                  <SelectContent>
                    {availableMaterials.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.name}{" "}
                        {"unit" in m && materialType !== "finished"
                          ? `(${m.unit})`
                          : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldError errors={field.state.meta.errors} />
              </Field>
            )}
          </form.Field>

          {/* Carton Stats for Finished Goods */}
          {materialType === "finished" && cartonStats && (
            <div className="rounded border bg-muted/30 p-3 space-y-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Available Inventory
              </p>
              <div className="flex gap-3">
                <div className="flex-1 text-center">
                  <p className="text-lg font-black text-emerald-600">{cartonStats.complete}</p>
                  <p className="text-[10px] font-bold uppercase text-muted-foreground">Full</p>
                </div>
                <div className="flex-1 text-center">
                  <p className="text-lg font-black text-amber-600">{cartonStats.partial}</p>
                  <p className="text-[10px] font-bold uppercase text-muted-foreground">Partial</p>
                </div>
                <div className="flex-1 text-center">
                  <p className="text-lg font-black text-primary">{cartonStats.total}</p>
                  <p className="text-[10px] font-bold uppercase text-muted-foreground">Total</p>
                </div>
              </div>
            </div>
          )}

          {/* Quantity Section */}
          <div className="flex gap-4">
            <form.Field name="quantity">
              {(field) => (
                <Field className="flex-1">
                  <FieldLabel>
                    {materialType === "finished" ? "Cartons" : "Quantity"}
                  </FieldLabel>
                  <Input
                    type="number"
                    step={materialType === "finished" ? "1" : "0.001"}
                    placeholder={
                      materialType === "finished" ? "0" : "Enter quantity"
                    }
                    value={field.state.value}
                    onChange={(e) => field.handleChange(e.target.value)}
                    disabled={finishedLooseOnly}
                    title={finishedLooseOnly ? "This product has no cartons; move it as loose packs" : undefined}
                  />
                  <FieldError errors={field.state.meta.errors} />
                </Field>
              )}
            </form.Field>

            {materialType === "finished" && (
              <form.Field name="looseUnits">
                {(field) => (
                  <Field className="flex-1">
                    <FieldLabel>Loose Units (Packs)</FieldLabel>
                    <Input
                      type="number"
                      step="1"
                      placeholder="0"
                      value={field.state.value}
                      onChange={(e) => field.handleChange(e.target.value)}
                    />
                    <FieldError errors={field.state.meta.errors} />
                  </Field>
                )}
              </form.Field>
            )}
          </div>

          {isRaw && showLotPicker && (
            <LotPicker
              name={selectedMaterial.name}
              unit={lotUnit}
              required={quantity}
              lots={materialLots}
              value={lotPicks}
              onChange={setLotPicks}
            />
          )}

          {/* Notes */}
          <form.Field name="notes">
            {(field) => (
              <Field>
                <FieldLabel>Notes (Optional)</FieldLabel>
                <Textarea
                  placeholder="Transfer reason or notes"
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                />
                <FieldError errors={field.state.meta.errors} />
              </Field>
            )}
          </form.Field>

          <div className="flex gap-2 pt-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              className="flex-1"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={form.state.isSubmitting || !lotsReady}
              className="flex-1"
            >
              {form.state.isSubmitting ? (
                <Loader2 className="mr-2 size-4 animate-spin" />
              ) : null}
              Transfer
            </Button>
          </div>
        </FieldGroup>
      </form>
    </ResponsiveDialog>
  );
};
