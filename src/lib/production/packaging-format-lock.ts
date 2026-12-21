import Big from "big.js";
import { normalizePackagingUsageBasis } from "@/lib/recipe-packaging";

export type PackagingFormatLockReason = "packing_jobs" | "finished_stock" | null;

export type PackagingFormatLockInfo = {
  isDefinitionLocked: boolean;
  lockReason: PackagingFormatLockReason;
};

export type PackagingScalarDefinition = {
  productId: string;
  formulaId: string | null;
  fillAmount: string | null | undefined;
  fillUnit: string | null | undefined;
  containerType: string;
  containerPackagingId: string;
  cartonPackagingId?: string | null;
  containersPerCarton?: number | null;
};

export type PackagingExtraItem = {
  packagingMaterialId: string;
  quantityPerContainer: number | string;
  usageBasis?: string | null;
};

function normalizeCartonId(value: string | null | undefined): string | null {
  return value && value !== "_none" ? value : null;
}

function decimalsEqual(
  left: number | string | null | undefined,
  right: number | string | null | undefined,
): boolean {
  const a = left === null || left === undefined || left === "" ? null : String(left).trim();
  const b = right === null || right === undefined || right === "" ? null : String(right).trim();
  if (a === null || b === null) return a === b;
  try {
    return new Big(a).eq(new Big(b));
  } catch {
    return a === b;
  }
}

export function hasPackagingScalarDefinitionChanged(
  existing: PackagingScalarDefinition,
  incoming: PackagingScalarDefinition,
): boolean {
  const incomingFormulaId = incoming.formulaId ?? existing.formulaId;
  return (
    incoming.productId !== existing.productId ||
    incomingFormulaId !== existing.formulaId ||
    !decimalsEqual(incoming.fillAmount, existing.fillAmount) ||
    (incoming.fillUnit || null) !== (existing.fillUnit || null) ||
    incoming.containerType !== existing.containerType ||
    incoming.containerPackagingId !== existing.containerPackagingId ||
    normalizeCartonId(incoming.cartonPackagingId) !== normalizeCartonId(existing.cartonPackagingId) ||
    (incoming.containersPerCarton || 0) !== (existing.containersPerCarton ?? 0)
  );
}

function serializeExtras(items: readonly PackagingExtraItem[]): string[] {
  return items
    .map((item) => {
      const basis = normalizePackagingUsageBasis(item.usageBasis);
      let quantity: string;
      try {
        quantity = new Big(String(item.quantityPerContainer).trim()).toString();
      } catch {
        quantity = String(item.quantityPerContainer).trim();
      }
      return `${item.packagingMaterialId}\0${basis}\0${quantity}`;
    })
    .sort();
}

export function hasAdditionalPackagingChanged(
  existingExtras: readonly PackagingExtraItem[],
  incomingExtras: readonly PackagingExtraItem[],
): boolean {
  if (existingExtras.length !== incomingExtras.length) return true;
  const a = serializeExtras(existingExtras);
  const b = serializeExtras(incomingExtras);
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return true;
  }
  return false;
}

export function hasPackagingDefinitionChanged(
  existing: PackagingScalarDefinition,
  existingExtras: readonly PackagingExtraItem[],
  incoming: PackagingScalarDefinition & { additionalPackaging: readonly PackagingExtraItem[] },
): boolean {
  return (
    hasPackagingScalarDefinitionChanged(existing, incoming) ||
    hasAdditionalPackagingChanged(existingExtras, incoming.additionalPackaging)
  );
}

export function getPackagingFormatLockMessage(reason: PackagingFormatLockReason): string | null {
  if (reason === "packing_jobs") {
    return "This packaging format has packing jobs. You can update the name and low stock alert here. To change its formula, pack size, carton setup, or materials, use Change setup to save a new version.";
  }
  if (reason === "finished_stock") {
    return "This packaging format has finished stock on hand. You can update the name and low stock alert here. To change its formula, pack size, carton setup, or materials, use Change setup to save a new version.";
  }
  return null;
}
