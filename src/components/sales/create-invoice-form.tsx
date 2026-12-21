// @ts-nocheck
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { toast } from "sonner";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createInvoiceSchema } from "@/db/zod_schemas";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useGetAllCustomers } from "@/hooks/sales/use-customers";
import { useCustomerCreditSummary } from "@/hooks/sales/use-customer-credit";
import { useCreateInvoice, useUpdateInvoice } from "@/hooks/sales/use-invoices";
import { useWallets } from "@/hooks/finance/use-finance";
import { useGetRecipePrices } from "@/hooks/sales/use-sales-config";
import { useGetRecipeRatesForEntity } from "@/hooks/sales/use-entity-recipe-rates";
import { getInventoryFn } from "@/server-functions/inventory/get-inventory-fn";
import { getCartonAvailabilityFn } from "@/server-functions/inventory/get-carton-availability-fn";
import { useGetDistributorDiscountRules } from "@/hooks/sales/use-discount-rules";
import { GENERAL_RECIPE_RATE_ENTITY_ID } from "@/lib/sales/entity-recipe-rate-config";
import {
    getApplicableDistributorFreeCartons,
    getDistributorRuleQuantity,
    isLooseOnlyRecipe,
} from "@/lib/sales/distributor-discount-rules";
import { ratePerPack } from "@/lib/sales/effective-cpp";
import {
    AlertCircle,
    BanknoteIcon,
    ChevronRight,
    Info,
    Loader2,
    MapPin,
    Phone,
    Warehouse,
    BadgeCheck,
    Percent,
    FileText,
    Tag,
} from "lucide-react";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "../ui/field";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import type { ItemFormValue, StockItem, RecipePriceEntry } from "./create-invoice-form/utils";
import { PKR, findStock, Section, ModeToggle, DirtyStateNotifier, blankItem, getLinePricingBreakdown, roundMoney, getLineUnitCostPerPack, getEditingInvoiceStockCredit } from "./create-invoice-form/utils";
import { InvoiceItemsSection } from "./create-invoice-form/invoice-items-section";
import { SettlementSection } from "./create-invoice-form/settlement-section";
import {
    calculatePaymentBreakdown,
    findDuplicatePaymentRows,
    type PaymentInput,
} from "./create-invoice-form/payment-rows-field";
import { invoiceFreightTotals, isFreightDeductedCustomer } from "@/lib/sales/freight";

/**
 * Freight rule for the invoice being edited or created. A saved invoice keeps the
 * rule it was created with; a new distributor invoice deducts freight.
 */
function resolveFreightDeducted(initialData: any, customerType: string): boolean {
    if (initialData?.id) return Boolean(initialData.freightDeducted);
    return isFreightDeductedCustomer(customerType);
}

type Props = {
    onSuccess: () => void;
    onCancel: () => void;
    onDirtyChange?: (isDirty: boolean) => void;
    initialData?: any;
    defaultCustomerType?: "distributor" | "retailer" | "wholesaler";
    lockedCustomerType?: boolean;
};

type InvoiceFormValues = {
    customerId: string;
    customerName: string;
    customerMobile: string;
    customerCnic: string;
    customerCity: string;
    customerState: string;
    customerBankAccount: string;
    customerType: "distributor" | "retailer" | "wholesaler";
    warehouseId: string;
    payments: PaymentInput[];
    paymentDueDate: string;
    expenses: number;
    expensesDescription: string;
    invoiceDiscount: number;
    invoiceDiscountDescription: string;
    remarks: string;
    items: ItemFormValue[];
};

function normalizeInvoiceCustomerType(
    rawCustomerType: string | null | undefined,
): InvoiceFormValues["customerType"] {
    if (rawCustomerType === "distributor") return "distributor";
    if (rawCustomerType === "wholesaler") return "wholesaler";
    return "retailer";
}

function deriveLegacyDistributorPricingState(rawItem: Record<string, unknown>, initialCustomerType: InvoiceFormValues["customerType"], isExistingInvoice: boolean) {
    if (initialCustomerType !== "distributor" || !isExistingInvoice || Boolean((rawItem as any).isPriceOverride)) {
        return {
            preserveStoredDistributorRate: false,
            legacyBaseCartonRate: 0,
        };
    }

    const tpPrice = Number((rawItem as any).tpPrice || 0);
    const marginPercent = Number((rawItem as any).marginPercent || 0);
    const numberOfCartons = Number((rawItem as any).numberOfCartons || 0);
    const manualFreeCartons = Number((rawItem as any).discountCartons || 0);
    const autoFreeCartons = Number((rawItem as any).freeCartons || 0);
    const chargedCartons = Math.max(0, numberOfCartons - manualFreeCartons - autoFreeCartons);
    const currentPerCartonPrice = roundMoney(Number((rawItem as any).perCartonPrice || 0));
    const netAmount = roundMoney(Number((rawItem as any).amount || 0));
    const effectiveCartonRate = chargedCartons > 0 ? roundMoney(netAmount / chargedCartons) : 0;
    const inferredBaseCartonRate = tpPrice > 0
        ? roundMoney(tpPrice)
        : (
            marginPercent > 0
                ? roundMoney(currentPerCartonPrice / Math.max(0.0001, 1 - marginPercent / 100))
                : 0
        );
    const looksLegacyStoredDistributorRate = currentPerCartonPrice > 0
        && chargedCartons > 0
        && Math.abs(effectiveCartonRate - currentPerCartonPrice) < 0.02
        && inferredBaseCartonRate > currentPerCartonPrice + 0.009;

    return {
        preserveStoredDistributorRate: looksLegacyStoredDistributorRate,
        legacyBaseCartonRate: looksLegacyStoredDistributorRate ? inferredBaseCartonRate : 0,
    };
}


export const CreateInvoiceForm = ({ onSuccess, onCancel, onDirtyChange, initialData, defaultCustomerType, lockedCustomerType }: Props) => {
    const { data: customers } = useGetAllCustomers();
    const isDistributorLocked = lockedCustomerType && defaultCustomerType === "distributor";
    const initialCustomerType = normalizeInvoiceCustomerType(
        initialData?.customerType || initialData?.customer?.customerType || defaultCustomerType || "retailer",
    );
    const isDistributorContext = isDistributorLocked || initialCustomerType === "distributor";

    const filteredCustomers = useMemo(() => {
        if (!customers) return [];
        if (isDistributorContext) {
            return customers.filter((c: any) => c.customerType === "distributor");
        }
        return customers.filter((c: any) => c.customerType !== "distributor");
    }, [customers, isDistributorContext]);

    const selectedCustomer = useMemo(() => {
        const customerId = initialData ? (initialData.customerId || "") : "";
        if (!customerId || !customers) return null;
        return customers.find((c: any) => c.id === customerId) || null;
    }, [customers, initialData]);

    const { data: inventoryData } = useSuspenseQuery({
        queryKey: ["inventory"],
        queryFn: () => getInventoryFn(),
    });
    const { data: walletsData } = useWallets();
    const { data: recipePricesData } = useGetRecipePrices();
    const wallets = walletsData || [];
    const warehouses = inventoryData ?? [];
    const resolvedInitialWarehouseId = initialData?.warehouseId || warehouses[0]?.id || "";

    const [customerMode, setCustomerMode] = useState<"existing" | "new">(
        isDistributorContext ? "existing" : (initialData?.customerId ? "existing" : (initialData?.customerName ? "new" : "existing"))
    );
    const [activeWarehouse, setActiveWarehouse] = useState<string>(resolvedInitialWarehouseId);
    const [availableStock, setAvailableStock] = useState<StockItem[]>([]);
    const isOrderConversionContext = !isDistributorContext && !!initialData?.orderId;
    const orderPreview = !isDistributorContext ? initialData?.orderPreview : null;
    const orderBookerPricingEntityId = !isDistributorContext
        ? (initialData?.orderBookerId || initialData?.order?.orderBookerId || "")
        : "";

    const recipePriceMap = useMemo(() => {
        const map = new Map<string, RecipePriceEntry>();
        if (!recipePricesData) return map;
        for (const rp of recipePricesData) {
            if (rp.invoicePricePerPack != null && rp.retailPricePerPack != null) {
                map.set(rp.recipeId, {
                    invoicePricePerPack: Number(rp.invoicePricePerPack),
                    retailPricePerPack: Number(rp.retailPricePerPack),
                    baseRateSource: "global_recipe_rate",
                    baseRateLabel: "Global recipe rate",
                });
            }
        }
        return map;
    }, [recipePricesData]);

    const { data: cartonAvailability } = useQuery({
        queryKey: ["carton-availability", activeWarehouse],
        queryFn: () => getCartonAvailabilityFn({ data: { warehouseId: activeWarehouse } }),
        enabled: !!activeWarehouse,
    });

    // When editing, saving first puts back the stock this invoice already took,
    // so count it as available here too.
    const editingStockCredit = useMemo(() => {
        const creditWarehouseId = initialData?.stockWarehouseId ?? initialData?.warehouseId;
        if (!initialData?.id || !activeWarehouse || creditWarehouseId !== activeWarehouse) return null;
        const warehouse = warehouses.find((warehouse: { id: string }) => warehouse.id === activeWarehouse);
        return getEditingInvoiceStockCredit(
            (initialData.items ?? []) as Array<Record<string, unknown>>,
            (warehouse?.finishedGoodsStock ?? []) as unknown as StockItem[],
        );
    }, [activeWarehouse, initialData, warehouses]);

    const getCartonInfo = useCallback((recipeId: string) => {
        const info = cartonAvailability?.find((c) => c.recipeId === recipeId)
            ?? { completeCartons: 0, partialCartons: 0, totalPacks: 0 };
        const credit = editingStockCredit?.get(recipeId);
        if (!credit) return info;
        return {
            ...info,
            completeCartons: Number(info.completeCartons || 0) + credit.cartons,
            totalPacks: Number(info.totalPacks || 0) + credit.units,
        };
    }, [cartonAvailability, editingStockCredit]);

    useEffect(() => {
        if (activeWarehouse) {
            const warehouse = warehouses.find((warehouse: { id: string }) => warehouse.id === activeWarehouse);
            const stock = (warehouse?.finishedGoodsStock ?? []) as unknown as StockItem[];
            setAvailableStock(editingStockCredit
                ? stock.map((s) => {
                    const credit = editingStockCredit.get(s.recipeId);
                    return credit
                        ? { ...s, quantityContainers: Number(s.quantityContainers || 0) + credit.units }
                        : s;
                })
                : stock);
        }
    }, [activeWarehouse, editingStockCredit, warehouses]);

    const { mutateAsync: createInvoice, isPending: isCreating } = useCreateInvoice();
    const { mutateAsync: updateInvoice, isPending: isUpdating } = useUpdateInvoice();
    const isPending = isCreating || isUpdating;

    const availableCustomerCreditRef = useRef(0);

    const form = useForm({
        defaultValues: initialData ? {
            customerId: initialData.customerId || "",
            customerName: initialData.customerName || "",
            customerMobile: initialData.customerMobile || "",
            customerCnic: "",
            customerCity: "",
            customerState: "",
            customerBankAccount: "",
            customerType: initialCustomerType,
            warehouseId: resolvedInitialWarehouseId,
            payments: ((initialData.payments ?? []) as Array<Record<string, any>>).map((payment) => {
                const notesStr = String(payment.notes || "");
                const digitalMatch = notesStr.match(/^\[(.*?)\]\s*From:\s*([^\s(]+)(?:\s*\((.*?)\))?(?:\s*·\s*(.*))?$/);
                const bankMatch = notesStr.match(/^From:\s*(.*?)\s*\(A\/C:\s*(.*?)\)(?:\s*·\s*(.*))?$/);

                let method = payment.method as PaymentInput["method"];
                let senderBankName = "";
                let senderAccountNumber = "";
                let digitalProvider = "";
                let senderMobileNumber = "";
                let senderAccountTitle = "";
                let residualNotes = notesStr;

                if (payment.method === "bank_transfer" && digitalMatch) {
                    method = "digital_wallet";
                    digitalProvider = digitalMatch[1];
                    senderMobileNumber = digitalMatch[2];
                    senderAccountTitle = digitalMatch[3] || "";
                    residualNotes = digitalMatch[4] || "";
                } else if (payment.method === "bank_transfer" && bankMatch) {
                    senderBankName = bankMatch[1];
                    senderAccountNumber = bankMatch[2];
                    residualNotes = bankMatch[3] || "";
                }

                return {
                    method,
                    amount: Number(payment.amount) || 0,
                    walletId: payment.walletId || "",
                    reference: payment.reference || "",
                    senderBankName,
                    senderAccountNumber,
                    digitalProvider,
                    senderMobileNumber,
                    senderAccountTitle,
                    chequeNumber: payment.chequeNumber || "",
                    chequeBank: payment.chequeBank || "",
                    chequeDate: payment.chequeDate ? new Date(payment.chequeDate).toISOString().split("T")[0] : "",
                    paymentDate: payment.paymentDate
                        ? new Date(payment.paymentDate).toISOString().slice(0, 16)
                        : new Date().toISOString().slice(0, 16),
                    sourceRecordId: payment.sourceRecordId || undefined,
                    expenseType: payment.expenseType || undefined,
                    status: payment.status,
                    notes: residualNotes,
                };
            }),
            paymentDueDate: initialData.paymentDueDate ? new Date(initialData.paymentDueDate).toISOString().split("T")[0] : "",
            expenses: Number(initialData.expenses) || 0,
            expensesDescription: initialData.expensesDescription || "",
            invoiceDiscount: Number(initialData.invoiceDiscount) || 0,
            invoiceDiscountDescription: initialData.invoiceDiscountDescription || "",
            remarks: initialData.remarks || "",
            items: ((initialData?.items ?? []) as Array<Record<string, unknown>>).map((it): ItemFormValue => {
                const legacyPricingState = deriveLegacyDistributorPricingState(it, initialCustomerType, Boolean(initialData?.id));
                return ({
                pack: String((it as any).pack || ""),
                recipeId: String((it as any).recipeId || ""),
                unitType: Number((it as any).numberOfCartons) > 0 ? "carton" : "units",
                numberOfCartons: Number((it as any).numberOfCartons) || 0,
                numberOfUnits: Number((it as any).numberOfUnits ?? (it as any).quantity) || 0,
                discountCartons: Number((it as any).discountCartons) || 0,
                packsPerCarton: Number((it as any).actualPackSize ?? (it as any).packsPerCarton) || 0,
                hsnCode: String((it as any).hsnCode || ""),
                perCartonPrice: Number((it as any).perCartonPrice) || 0,
                retailPrice: Number((it as any).retailPrice) || 0,
                isPriceOverride: Boolean((it as any).isPriceOverride),
                preserveStoredDistributorRate: legacyPricingState.preserveStoredDistributorRate,
                legacyBaseCartonRate: legacyPricingState.legacyBaseCartonRate,
            });
            }),
        } : {
            customerId: "",
            customerName: "",
            customerMobile: "",
            customerCnic: "",
            customerCity: "",
            customerState: "",
            customerBankAccount: "",
            customerType: initialCustomerType,
            warehouseId: resolvedInitialWarehouseId,
            payments: [],
            paymentDueDate: "",
            expenses: 0,
            expensesDescription: "",
            invoiceDiscount: 0,
            invoiceDiscountDescription: "",
            remarks: "",
            items: [blankItem()],
        },
        onSubmit: async ({ value }) => {
            const unfilledItems = value.items.filter((item) => !item.recipeId);
            if (unfilledItems.length > 0) {
                toast.error("All invoice lines must have a product selected.");
                return;
            }

            const pricingMode = value.customerType === "distributor" ? "distributor" : "retailer";
            const totalAmount = computeTotal(
                value.items,
                availableStock,
                pricingMode,
                discountRuleMap,
                pricingMode === "distributor" ? selectedCustomerDefaultMargin : 0,
                recipePriceMapWithEntityRates,
            );
            const expenses = roundMoney(Number(value.expenses) || 0);
            const invoiceDiscount = roundMoney(Number(value.invoiceDiscount) || 0);
            if (invoiceDiscount > totalAmount) {
                toast.error(`Discount (${PKR(invoiceDiscount)}) cannot exceed items total (${PKR(totalAmount)}).`);
                return;
            }
            const netSaleAmount = roundMoney(Math.max(0, totalAmount - invoiceDiscount));
            const isNewInvoice = !initialData?.id;
            const { invoiceTotal: totalPayable, freightPaid } = invoiceFreightTotals({
                netAmount: netSaleAmount,
                freight: expenses,
                freightDeducted: resolveFreightDeducted(initialData, value.customerType),
            });
            if (freightPaid > totalPayable) {
                toast.error(`Freight (${PKR(freightPaid)}) cannot be more than the invoice total (${PKR(totalPayable)}).`);
                return;
            }
            // On a saved invoice the freight is already one of the payment rows.
            const paymentBreakdown = calculatePaymentBreakdown(
                totalPayable,
                value.payments,
                isNewInvoice ? freightPaid : 0,
            );

            if (paymentBreakdown.overAllocatedAmount > 0) {
                toast.error(`Payments exceed the invoice total by ${PKR(paymentBreakdown.overAllocatedAmount)}.`);
                return;
            }
            if (findDuplicatePaymentRows(value.payments).size > 0) {
                toast.error("Duplicate payment rows are not allowed.");
                return;
            }
            for (let i = 0; i < value.payments.length; i++) {
                const payment = value.payments[i];
                if (Number(payment.amount) <= 0) {
                    toast.error(`Payment ${i + 1}: Amount must be greater than zero.`);
                    return;
                }
                if (payment.method !== "expense_offset" && payment.method !== "customer_credit" && !payment.walletId) {
                    toast.error(
                        payment.method === "cash"
                            ? `Payment ${i + 1}: Select a cash destination account.`
                            : `Payment ${i + 1}: Select a bank destination account.`,
                    );
                    return;
                }
                if (payment.method === "bank_transfer") {
                    if (!payment.senderBankName?.trim()) {
                        toast.error(`Payment ${i + 1}: Distributor bank name is required.`);
                        return;
                    }
                    if (!payment.senderAccountNumber?.trim()) {
                        toast.error(`Payment ${i + 1}: Distributor account number / IBAN is required.`);
                        return;
                    }
                    if (!payment.reference?.trim()) {
                        toast.error(`Payment ${i + 1}: Transaction reference is required.`);
                        return;
                    }
                }
                if (payment.method === "digital_wallet") {
                    if (!payment.digitalProvider?.trim()) {
                        toast.error(`Payment ${i + 1}: Digital platform / provider is required.`);
                        return;
                    }
                    if (!payment.senderMobileNumber?.trim()) {
                        toast.error(`Payment ${i + 1}: Sender mobile / account number is required.`);
                        return;
                    }
                    if (!payment.reference?.trim()) {
                        toast.error(`Payment ${i + 1}: Transaction ID (TID) is required.`);
                        return;
                    }
                }
                if (payment.method === "cheque") {
                    if (!payment.chequeBank?.trim()) {
                        toast.error(`Payment ${i + 1}: Cheque bank name is required.`);
                        return;
                    }
                    if (!payment.chequeNumber?.trim()) {
                        toast.error(`Payment ${i + 1}: Cheque number is required.`);
                        return;
                    }
                    if (!payment.chequeDate) {
                        toast.error(`Payment ${i + 1}: Cheque date is required.`);
                        return;
                    }
                }
            }

            const newCreditAllocated = roundMoney(
                value.payments
                    .filter((p) => !p.status && p.method === "customer_credit")
                    .reduce((sum, p) => sum + Number(p.amount || 0), 0),
            );
            if (newCreditAllocated > availableCustomerCreditRef.current) {
                toast.error(
                    `Store Credit allocated (${PKR(newCreditAllocated)}) exceeds available credit (${PKR(availableCustomerCreditRef.current)}).`,
                );
                return;
            }

            if (paymentBreakdown.payLaterAmount > 0 && !value.paymentDueDate) {
                toast.error("Please set a Payment Due Date for the amount being paid later.");
                return;
            }

            try {
                const normalizedItems = value.items.map((item) => {
                    const migratedLegacyBaseCartonRate =
                        item.preserveStoredDistributorRate && Number(item.legacyBaseCartonRate || 0) > 0
                            ? roundMoney(Number(item.legacyBaseCartonRate || 0))
                            : null;
                    const preserveStoredDistributorRate = Boolean(item.preserveStoredDistributorRate && !migratedLegacyBaseCartonRate);
                    return {
                        ...item,
                        perCartonPrice: migratedLegacyBaseCartonRate ?? item.perCartonPrice,
                        isPriceOverride: Boolean(item.isPriceOverride || preserveStoredDistributorRate),
                        preserveStoredDistributorRate,
                        legacyBaseCartonRate: 0,
                    };
                });
                const normalizedPayments = value.payments.map((payment) => {
                    const isDigital = payment.method === "digital_wallet";
                    const isBank = payment.method === "bank_transfer";
                    const backendMethod: "cash" | "bank_transfer" | "cheque" | "expense_offset" | "customer_credit" =
                        isDigital ? "bank_transfer" : payment.method;

                    let formattedNotes = payment.notes?.trim() || undefined;
                    if (isDigital) {
                        const provider = payment.digitalProvider?.trim() || "Digital Account";
                        const mobile = payment.senderMobileNumber?.trim() || "";
                        const title = payment.senderAccountTitle?.trim();
                        const titlePart = title ? ` (${title})` : "";
                        const prefix = `[${provider}] From: ${mobile}${titlePart}`;
                        formattedNotes = formattedNotes ? `${prefix} · ${formattedNotes}` : prefix;
                    } else if (isBank) {
                        const bankName = payment.senderBankName?.trim();
                        const accNo = payment.senderAccountNumber?.trim();
                        if (bankName || accNo) {
                            const prefix = `From: ${bankName || "Unknown Bank"} (A/C: ${accNo || "—"})`;
                            formattedNotes = formattedNotes ? `${prefix} · ${formattedNotes}` : prefix;
                        }
                    }

                    return {
                        method: backendMethod,
                        amount: roundMoney(Number(payment.amount)),
                        walletId:
                            payment.method === "expense_offset" || payment.method === "customer_credit"
                                ? undefined
                                : payment.walletId || undefined,
                        reference: payment.reference?.trim() || undefined,
                        chequeNumber: payment.chequeNumber?.trim() || undefined,
                        chequeBank: payment.chequeBank?.trim() || undefined,
                        chequeDate: payment.chequeDate
                            ? new Date(`${payment.chequeDate}T12:00:00`)
                            : undefined,
                        paymentDate: new Date(payment.paymentDate),
                        sourceRecordId: payment.sourceRecordId,
                        notes: formattedNotes,
                        instantVerify:
                            payment.method === "cash" ||
                            payment.method === "expense_offset" ||
                            payment.method === "customer_credit"
                                ? false
                                : Boolean(payment.instantVerify),
                    };
                });
                const commonPayload = {
                    warehouseId: activeWarehouse,
                    paymentDueDate: value.paymentDueDate
                        ? new Date(`${value.paymentDueDate}T12:00:00`)
                        : undefined,
                    expenses,
                    expensesDescription: value.expensesDescription || undefined,
                    invoiceDiscount,
                    invoiceDiscountDescription: value.invoiceDiscountDescription || undefined,
                    remarks: value.remarks || undefined,
                    items: normalizedItems,
                };

                if (initialData?.id) {
                    const newPayments = normalizedPayments.filter(
                        (_, idx) => !value.payments[idx]?.status,
                    );
                    await updateInvoice({
                        ...commonPayload,
                        id: initialData.id,
                        newPayments: newPayments.length > 0 ? newPayments : undefined,
                    } as never);
                } else {
                    const payload = {
                    ...commonPayload,
                    items: normalizedItems,
                    customerName: customerMode === "existing" ? undefined : (value.customerName || undefined),
                    customerMobile: customerMode === "existing" ? undefined : (value.customerMobile || undefined),
                    customerCnic: customerMode === "existing" ? undefined : (value.customerCnic || undefined),
                    customerCity: customerMode === "existing" ? undefined : (value.customerCity || undefined),
                    customerState: customerMode === "existing" ? undefined : (value.customerState || undefined),
                    customerBankAccount: customerMode === "existing" ? undefined : (value.customerBankAccount || undefined),
                    customerId: customerMode === "existing" ? value.customerId : undefined,
                    customerType: value.customerType,
                    payments: normalizedPayments,
                    orderId: initialData?.orderId,
                };
                    const validatedData = createInvoiceSchema.parse(payload);
                    await createInvoice(validatedData as any);
                }
                form.reset();
                onSuccess();
            } catch (error: unknown) {
                if (error instanceof z.ZodError) {
                    const friendlyMessages = error.issues.map((issue) => {
                        const path = issue.path.join(".");
                        const fieldLabels: Record<string, string> = {
                            customerId: "Customer",
                            customerName: "Customer name",
                            warehouseId: "Warehouse",
                            payments: "Payments",
                            paymentDueDate: "Payment Due Date",
                        };
                        const itemMatch = path.match(/^items\[(\d+)\]\.(\w+)$/);
                        if (itemMatch) {
                            const itemNum = Number(itemMatch[1]) + 1;
                            const field = itemMatch[2];
                            const labelMap: Record<string, string> = {
                                recipeId: "Product",
                                hsnCode: "HSN code",
                                perCartonPrice: "Price per carton",
                                retailPrice: "Retail price (MRP)",
                                pack: "Product name",
                            };
                            return `Item #${itemNum}: ${labelMap[field] ?? field} — ${issue.message}`;
                        }
                        return `${fieldLabels[path] ?? path} — ${issue.message}`;
                    });
                    toast.error("Please fix the following:\n" + friendlyMessages.join("\n"));
                } else {
                    console.error("[invoice-settlement] client/server totalPayable divergence", {
                        clientTotalPayable: totalPayable,
                        clientTotalAmount: totalAmount,
                        expenses,
                        invoiceDiscount,
                        payments: value.payments,
                    });
                    toast.error((error instanceof Error ? error.message : "Something went wrong. Please try again."));
                }
            }
        },
    });

    useEffect(() => {
        form.setFieldValue("warehouseId", activeWarehouse);
    }, [activeWarehouse, form]);

    useEffect(() => {
        if (isDistributorContext) return;
        if (customerMode === "new") {
            form.setFieldValue("customerId", "");
        } else {
            form.setFieldValue("customerName", "");
            form.setFieldValue("customerMobile", "");
            form.setFieldValue("customerCnic", "");
            form.setFieldValue("customerCity", "");
            form.setFieldValue("customerState", "");
            form.setFieldValue("customerBankAccount", "");
            form.setFieldValue("customerType", normalizeInvoiceCustomerType(defaultCustomerType || "retailer"));
        }
    }, [customerMode, form, isDistributorContext, defaultCustomerType]);

    const handleFocus = useCallback((e: React.FocusEvent<HTMLInputElement>) => {
        e.target.select();
    }, []);

    const selectedCustomerId = useStore(form.store, (s) => s.values.customerId);
    const selectedCustomerData = useMemo(() => {
        if (!selectedCustomerId || !customers) return null;
        return customers.find((c: any) => c.id === selectedCustomerId) || null;
    }, [selectedCustomerId, customers]);
    const selectedCustomerDefaultMargin = Number(selectedCustomerData?.defaultMargin || 0);

    const { data: creditSummary } = useCustomerCreditSummary(
        customerMode === "existing" ? (selectedCustomerId || initialData?.customerId || null) : null,
        customerMode === "existing" && Boolean(selectedCustomerId || initialData?.customerId),
    );
    const availableCustomerCredit = roundMoney(
        creditSummary?.creditBalance ?? Number(selectedCustomerData?.creditBalance ?? 0),
    );
    availableCustomerCreditRef.current = availableCustomerCredit;

    // Fetch distributor-specific recipe rates when a distributor is selected
    const { data: distributorRecipeRates } = useGetRecipeRatesForEntity(
        "distributor",
        isDistributorContext ? selectedCustomerId : "",
        isDistributorContext && !!selectedCustomerId,
    );

    const { data: orderBookerRecipeRates } = useGetRecipeRatesForEntity(
        "order_booker",
        orderBookerPricingEntityId,
        !isDistributorContext && !!orderBookerPricingEntityId,
    );

    const { data: generalRecipeRates } = useGetRecipeRatesForEntity(
        "general",
        GENERAL_RECIPE_RATE_ENTITY_ID,
        !isDistributorContext,
    );

    // Overlay entity-specific configured carton rates into global recipe base rates.
    // Non-distributor priority: order booker -> general walk-in -> global recipe rate.
    // ratePerPack rounds exactly as the server does. A different rounding would give a
    // different carton rate, causing "Payments cannot exceed invoice total".
    const recipePriceMapWithEntityRates = useMemo(() => {
        const map = new Map(recipePriceMap);
        if (distributorRecipeRates && isDistributorContext) {
            for (const dr of distributorRecipeRates as any[]) {
                const perPack = ratePerPack(dr.pricePerCarton, dr.containersPerCarton);
                const existing = map.get(dr.recipeId);
                map.set(dr.recipeId, {
                    invoicePricePerPack: perPack,
                    retailPricePerPack: existing?.retailPricePerPack ?? 0,
                    baseRateSource: "distributor_recipe_rate",
                    baseRateLabel: "Distributor recipe rate",
                });
            }
            return map;
        }

        if (generalRecipeRates && !isDistributorContext) {
            for (const gr of generalRecipeRates as any[]) {
                const perPack = ratePerPack(gr.pricePerCarton, gr.containersPerCarton);
                const existing = map.get(gr.recipeId);
                map.set(gr.recipeId, {
                    invoicePricePerPack: perPack,
                    retailPricePerPack: existing?.retailPricePerPack ?? 0,
                    baseRateSource: "general_recipe_rate",
                    baseRateLabel: "General walk-in recipe rate",
                });
            }
        }

        if (orderBookerRecipeRates && orderBookerPricingEntityId) {
            for (const obr of orderBookerRecipeRates as any[]) {
                const perPack = ratePerPack(obr.pricePerCarton, obr.containersPerCarton);
                const existing = map.get(obr.recipeId);
                map.set(obr.recipeId, {
                    invoicePricePerPack: perPack,
                    retailPricePerPack: existing?.retailPricePerPack ?? 0,
                    baseRateSource: "order_booker_recipe_rate",
                    baseRateLabel: "Order-booker recipe rate",
                });
            }
        }
        return map;
    }, [
        recipePriceMap,
        distributorRecipeRates,
        isDistributorContext,
        generalRecipeRates,
        orderBookerRecipeRates,
        orderBookerPricingEntityId,
    ]);

    useEffect(() => {
        if (customerMode === "existing" && selectedCustomerData?.customerType) {
            form.setFieldValue("customerType", normalizeInvoiceCustomerType(selectedCustomerData.customerType));
        }
    }, [customerMode, selectedCustomerData, form]);

    const { data: distributorDiscountRules } = useGetDistributorDiscountRules(
        isDistributorContext ? selectedCustomerId : "",
        isDistributorContext && !!selectedCustomerId,
    );

    // Build a map of recipeId → discount rule for fast lookup
    const discountRuleMap = useMemo(() => {
        const map = new Map<string, any[]>();
        if (!distributorDiscountRules) return map;
        for (const rule of distributorDiscountRules) {
            if (!rule.recipeId) continue;
            const existing = map.get(rule.recipeId) ?? [];
            existing.push(rule);
            map.set(rule.recipeId, existing);
        }
        return map;
    }, [distributorDiscountRules]);

    return (
        <form
            onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); form.handleSubmit(); }}
            className="space-y-5 pb-12 mt-2"
        >
            {onDirtyChange && <DirtyStateNotifier form={form} onDirtyChange={onDirtyChange} />}

            <FieldGroup>
                <Section icon={Warehouse} title={isDistributorContext ? "Distributor" : "Customer"} subtitle={isDistributorContext ? "Select a pre-configured distributor" : "Who is this invoice for?"} step={1}>
                    {!isDistributorContext && <ModeToggle value={customerMode} onChange={setCustomerMode} />}
                    {customerMode === "existing" || isDistributorContext ? (
                        <form.Field
                            name="customerId"
                            validators={{
                                onChange: z.string().min(1, isDistributorContext ? "Please select a distributor" : "Please select a customer"),
                                onSubmit: z.string().min(1, isDistributorContext ? "Please select a distributor" : "Please select a customer"),
                            }}
                        >
                            {(field) => (
                                <Field>
                                    <FieldLabel>{isDistributorContext ? "Select Distributor" : "Select Customer"} <span className="text-destructive">*</span></FieldLabel>
                                    <Select value={field.state.value} onValueChange={field.handleChange}>
                                        <SelectTrigger className={cn("h-10", !field.state.value && field.state.meta.isTouched && "border-destructive")}>
                                            <SelectValue placeholder={isDistributorContext ? "Choose a distributor…" : "Choose a customer…"} />
                                        </SelectTrigger>
                                        <SelectContent>
                                             {filteredCustomers.map((customer: { id: string; name: string; customerType?: string; defaultMargin?: string | number | null }) => (
                                                <SelectItem key={customer.id} value={customer.id}>
                                                    <div className="flex items-center gap-2">
                                                        <span className="font-medium">{customer.name}</span>
                                                        {isDistributorContext && customer.defaultMargin != null && Number(customer.defaultMargin) > 0 && (
                                                            <Badge variant="secondary" className="text-[9px] px-1.5 py-0 h-4 gap-0.5">
                                                                <Percent className="size-2.5" />
                                                                {customer.defaultMargin}%
                                                            </Badge>
                                                        )}
                                                        {!isDistributorContext && (
                                                            <Badge variant="secondary" className="text-[9px] capitalize px-1.5 py-0 h-4">{customer.customerType}</Badge>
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
                    ) : null}
                    {isDistributorContext && selectedCustomerData && (
                        <div className="mt-3 p-3 rounded-lg bg-muted/40 border border-border/60 space-y-1.5">
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground mb-1">
                                <Info className="size-3.5" />
                                Distributor Pricing Info
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div className="flex items-center gap-1.5 text-xs">
                                    <Percent className="size-3 text-muted-foreground" />
                                    <span className="text-muted-foreground">Default Margin:</span>
                                    <span className="font-semibold">{selectedCustomerData.defaultMargin || 0}%</span>
                                </div>
                                <div className="flex items-center gap-1.5 text-xs">
                                    <FileText className="size-3 text-muted-foreground" />
                                    <span className="text-muted-foreground">Discount Rules:</span>
                                    <span className="font-semibold">{distributorDiscountRules?.length || 0}</span>
                                </div>
                            </div>
                        </div>
                    )}
                    {!isDistributorContext && customerMode === "new" && (
                        <div className="space-y-4">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <form.Field name="customerName">
                                    {(field) => (
                                        <Field>
                                            <FieldLabel><Warehouse className="size-3 mr-1 inline" /> Name <span className="text-destructive">*</span></FieldLabel>
                                            <Input value={field.state.value} onChange={(e) => field.handleChange(e.target.value)} placeholder="e.g. Hamza Traders" className={cn(field.state.meta.errors.length > 0 && "border-destructive")} />
                                            <FieldError errors={field.state.meta.errors} />
                                        </Field>
                                    )}
                                </form.Field>
                                <form.Field name="customerMobile">
                                    {(field) => (
                                        <Field>
                                            <FieldLabel><Phone className="size-3 mr-1 inline" /> Mobile <span className="ml-1 text-[10px] text-muted-foreground font-normal">(optional)</span></FieldLabel>
                                            <Input value={field.state.value} onChange={(e) => field.handleChange(e.target.value)} placeholder="03xx-xxxxxxx" />
                                        </Field>
                                    )}
                                </form.Field>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                <form.Field name="customerCnic">
                                    {(field) => (
                                        <Field>
                                            <FieldLabel><BadgeCheck className="size-3 mr-1 inline" /> CNIC <span className="ml-1 text-[10px] text-muted-foreground font-normal">(optional)</span></FieldLabel>
                                            <Input value={field.state.value} onChange={(e) => field.handleChange(e.target.value)} placeholder="xxxxx-xxxxxxx-x" />
                                        </Field>
                                    )}
                                </form.Field>
                                <form.Field name="customerCity">
                                    {(field) => (
                                        <Field>
                                            <FieldLabel><MapPin className="size-3 mr-1 inline" /> City</FieldLabel>
                                            <Input value={field.state.value} onChange={(e) => field.handleChange(e.target.value)} placeholder="Lahore" />
                                        </Field>
                                    )}
                                </form.Field>
                                <form.Field name="customerState">
                                    {(field) => (
                                        <Field>
                                            <FieldLabel>Province</FieldLabel>
                                            <Input value={field.state.value} onChange={(e) => field.handleChange(e.target.value)} placeholder="Punjab" />
                                        </Field>
                                    )}
                                </form.Field>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <form.Field name="customerBankAccount">
                                    {(field) => (
                                        <Field>
                                            <FieldLabel><BanknoteIcon className="size-3 mr-1 inline" /> Bank / Wallet</FieldLabel>
                                            <Input value={field.state.value} onChange={(e) => field.handleChange(e.target.value)} placeholder="IBAN or EasyPaisa / JazzCash" />
                                        </Field>
                                    )}
                                </form.Field>
                                <form.Field name="customerType">
                                    {(field) => (
                                        <Field>
                                            <FieldLabel>Customer Type</FieldLabel>
                                            <Select value={field.state.value} onValueChange={(v: any) => field.handleChange(v)}>
                                                <SelectTrigger><SelectValue /></SelectTrigger>
                                                <SelectContent>
                                                    <SelectItem value="distributor">Distributor</SelectItem>
                                                    <SelectItem value="retailer">Retailer</SelectItem>
                                                    <SelectItem value="wholesaler">Wholesaler</SelectItem>
                                                </SelectContent>
                                            </Select>
                                        </Field>
                                    )}
                                </form.Field>
                            </div>
                        </div>
                    )}
                </Section>

                <Section icon={Warehouse} title="Dispatch Settings" subtitle="Choose where stock will be dispatched from" step={2}>
                    <div className="max-w-xl">
                        <form.Field name="warehouseId">
                            {(field) => (
                                <Field>
                                    <FieldLabel>Source Warehouse <span className="text-destructive">*</span></FieldLabel>
                                    <Select value={activeWarehouse} onValueChange={(val: any) => { setActiveWarehouse(val); field.handleChange(val); }}>
                                        <SelectTrigger><SelectValue placeholder="Select warehouse" /></SelectTrigger>
                                        <SelectContent>
                                             {warehouses.map((warehouse: { id: string; name: string; finishedGoodsStock?: unknown[] }) => (
                                                <SelectItem key={warehouse.id} value={warehouse.id}>
                                                    <div className="flex items-center gap-2">
                                                        <Warehouse className="size-3 text-muted-foreground" />
                                                        <span>{warehouse.name}</span>
                                                        {(warehouse.finishedGoodsStock?.length ?? 0) > 0 && <Badge variant="secondary" className="text-[9px] px-1.5 h-4">{warehouse.finishedGoodsStock?.length ?? 0} SKUs</Badge>}
                                                    </div>
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    <FieldDescription>Stock will be deducted from here.</FieldDescription>
                                    <FieldError errors={field.state.meta.errors} />
                                </Field>
                            )}
                        </form.Field>

                    </div>
                </Section>

                <form.Subscribe selector={(s) => s.values}>
                    {(values) => {
                        const items: ItemFormValue[] = values.items || [];
                        const expenses = roundMoney(Number(values.expenses) || 0);
                        const isDistributorInvoice = values.customerType === "distributor";
                        const pricingMode = isDistributorInvoice ? "distributor" : "retailer";
                        const invoiceDiscount = roundMoney(Number(values.invoiceDiscount) || 0);
                        const paymentRows = (values.payments || []) as PaymentInput[];
                        const totalAmount = computeTotal(
                            items,
                            availableStock,
                            pricingMode,
                            discountRuleMap,
                            pricingMode === "distributor" ? selectedCustomerDefaultMargin : 0,
                            recipePriceMapWithEntityRates,
                        );
                        const appliedDiscount = Math.min(invoiceDiscount, totalAmount);
                        const totalProfit = roundMoney(
                            computeProfit(
                                items,
                                availableStock,
                                recipePriceMapWithEntityRates,
                                pricingMode,
                                discountRuleMap,
                                pricingMode === "distributor" ? selectedCustomerDefaultMargin : 0,
                            ) - appliedDiscount,
                        );
                        const freightDeducted = resolveFreightDeducted(initialData, values.customerType);
                        const { invoiceTotal: totalPayable, freightPaid } = invoiceFreightTotals({
                            netAmount: roundMoney(totalAmount - appliedDiscount),
                            freight: expenses,
                            freightDeducted,
                        });

                        return (
                            <div className="space-y-5">
                                {isOrderConversionContext && orderPreview && (
                                    <Section
                                        icon={FileText}
                                        title="Booked Order Preview"
                                        subtitle={`Converted from booked order #${orderPreview.billNumber ?? initialData?.orderId}`}
                                    >
                                        <div className="space-y-4">
                                            <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                                                <div className="rounded-xl border border-border/60 bg-muted/20 p-3">
                                                    <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                                                        Order Booker
                                                    </p>
                                                    <p className="mt-1 text-sm font-semibold">
                                                        {orderPreview.orderBookerName || "—"}
                                                    </p>
                                                </div>
                                                <div className="rounded-xl border border-border/60 bg-muted/20 p-3">
                                                    <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                                                        Shopkeeper
                                                    </p>
                                                    <p className="mt-1 text-sm font-semibold">
                                                        {orderPreview.shopkeeperName || selectedCustomerData?.name || "—"}
                                                    </p>
                                                    {orderPreview.shopkeeperMobile && (
                                                        <p className="mt-1 text-xs text-muted-foreground">
                                                            {orderPreview.shopkeeperMobile}
                                                        </p>
                                                    )}
                                                </div>
                                                <div className="rounded-xl border border-border/60 bg-muted/20 p-3">
                                                    <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                                                        Booked Value
                                                    </p>
                                                    <p className="mt-1 text-sm font-semibold tabular-nums">
                                                        {PKR(Number(orderPreview.totalAmount) || 0)}
                                                    </p>
                                                </div>
                                                <div className="rounded-xl border border-border/60 bg-muted/20 p-3">
                                                    <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                                                        Lines
                                                    </p>
                                                    <div className="mt-1 flex items-center gap-2">
                                                        <p className="text-sm font-semibold">
                                                            {orderPreview.items?.length || 0}
                                                        </p>
                                                        {orderPreview.status && (
                                                            <Badge variant="secondary" className="capitalize">
                                                                {orderPreview.status}
                                                            </Badge>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="overflow-hidden rounded-xl border border-border/60">
                                                <div className="hidden grid-cols-[minmax(0,2fr)_0.9fr_0.9fr_1fr_1fr] gap-2 border-b bg-muted/30 px-4 py-2 text-[10px] font-bold uppercase tracking-wider text-muted-foreground md:grid">
                                                    <div>Product</div>
                                                    <div>Booked Unit</div>
                                                    <div className="text-right">Qty</div>
                                                    <div className="text-right">Rate</div>
                                                    <div className="text-right">Amount</div>
                                                </div>
                                                <div className="divide-y divide-border/60">
                                                    {(orderPreview.items ?? []).map((item: any, index: number) => (
                                                        <div
                                                            key={`${item.productName}-${index}`}
                                                            className="grid gap-2 px-4 py-3 text-sm md:grid-cols-[minmax(0,2fr)_0.9fr_0.9fr_1fr_1fr] md:items-center"
                                                        >
                                                            <div className="font-medium">{item.productName}</div>
                                                            <div className="text-muted-foreground">{item.unitLabel}</div>
                                                            <div className="tabular-nums md:text-right">{item.quantity}</div>
                                                            <div className="tabular-nums md:text-right">{PKR(Number(item.rate) || 0)}</div>
                                                            <div className="font-semibold tabular-nums md:text-right">{PKR(Number(item.amount) || 0)}</div>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>

                                            <p className="text-xs text-muted-foreground">
                                                These booked-order values are preloaded into the invoice editor below so you can review before saving.
                                            </p>
                                        </div>
                                    </Section>
                                )}

                                <Section
                                    icon={AlertCircle}
                                    title="Invoice Items"
                                    subtitle="Products being sold in this invoice"
                                    step={3}
                                    action={!activeWarehouse ? <p className="text-[11px] text-amber-600 flex items-center gap-1"><AlertCircle className="size-3" /> Select a warehouse first</p> : null}
                                >
                                    <InvoiceItemsSection
                                        form={form}
                                        items={items}
                                        availableStock={availableStock}
                                        activeWarehouse={activeWarehouse}
                                        totalAmount={totalAmount}
                                        getCartonInfo={getCartonInfo}
                                        handleFocus={handleFocus}
                                        recipePriceMap={recipePriceMapWithEntityRates}
                                        discountRuleMap={discountRuleMap}
                                        isDistributor={isDistributorInvoice}
                                        preserveOrderLineRate={isOrderConversionContext}
                                        customerDefaultMargin={selectedCustomerDefaultMargin}
                                    />
                                </Section>

                                <SettlementSection
                                    form={form}
                                    totalAmount={totalAmount}
                                    totalProfit={totalProfit}
                                    expenses={expenses}
                                    invoiceDiscount={appliedDiscount}
                                    totalPayable={totalPayable}
                                    freightDeducted={freightDeducted}
                                    freightPaidNow={initialData?.id ? 0 : freightPaid}
                                    freightLocked={Boolean(initialData?.id && initialData?.freightDeducted)}
                                    payments={paymentRows}
                                    wallets={wallets}
                                    isEditing={Boolean(initialData?.id)}
                                    handleFocus={handleFocus}
                                    availableCustomerCredit={availableCustomerCredit}
                                />
                            </div>
                        );
                    }}
                </form.Subscribe>

                <form.Subscribe selector={(s) => [s.canSubmit, s.isSubmitting]}>
                    {([canSubmit, isSubmitting]: any) => (
                        <div className="sticky bottom-0 bg-background/90 backdrop-blur-md border-t px-4 py-3 -mx-1 rounded-b-xl">
                            {!canSubmit && !isSubmitting && (
                                <div className="mb-2 px-3 py-2 bg-destructive/10 border border-destructive/20 rounded-lg">
                                    <p className="text-xs text-destructive font-medium flex items-center gap-1.5">
                                        <AlertCircle className="size-3.5 shrink-0" />
                                        Please fix validation errors above before generating the invoice.
                                    </p>
                                </div>
                            )}
                            <div className="flex items-center justify-between gap-3 max-w-full">
                                <p className="text-xs text-muted-foreground hidden sm:block">Please verify all entries before generating the invoice.</p>
                                <div className="flex gap-2.5 ml-auto">
                                    <Button type="button" variant="outline" size="lg" onClick={onCancel} disabled={isPending || isSubmitting} className="min-w-24">
                                        Cancel
                                    </Button>
                                    <Button type="submit" size="lg" disabled={isPending || isSubmitting} className="min-w-40 gap-2 font-bold">
                                        {isPending || isSubmitting ? <><Loader2 className="size-4 animate-spin" /> Processing…</> : <><ChevronRight className="size-4" /> Generate Invoice</>}
                                    </Button>
                                </div>
                            </div>
                        </div>
                    )}
                </form.Subscribe>
            </FieldGroup>
        </form>
    );
};

function computeTotal(
    items: ItemFormValue[],
    availableStock: StockItem[],
    pricingMode: "retailer" | "distributor" = "retailer",
    discountRuleMap?: Map<string, any[]>,
    marginPercent = 0,
    recipePriceMap?: Map<string, RecipePriceEntry>,
): number {
    return roundMoney(items.reduce((acc, item) => {
        const stock = findStock(availableStock, item.recipeId);
        const recipeDefault = stock?.recipe?.containersPerCarton || 1;
        const autoFreeCartons = getAutoDiscountCartons(item, discountRuleMap, stock);
        const configuredPricePerPack = recipePriceMap?.get(item.recipeId)?.invoicePricePerPack;
        return acc + getLinePricingBreakdown(
            item,
            recipeDefault,
            undefined,
            pricingMode,
            autoFreeCartons,
            marginPercent,
            configuredPricePerPack,
        ).netAmount;
    }, 0));
}

function computeProfit(
    items: ItemFormValue[],
    availableStock: StockItem[],
    recipePriceMap: Map<string, RecipePriceEntry>,
    pricingMode: "retailer" | "distributor" = "retailer",
    discountRuleMap?: Map<string, any[]>,
    marginPercent = 0,
): number {
    return roundMoney(items.reduce((acc, item) => {
        const stock = findStock(availableStock, item.recipeId);
        const recipeDefault = Number(stock?.recipe?.containersPerCarton || item.packsPerCarton || 1);
        const recipePricing = recipePriceMap.get(item.recipeId);
        const unitCostPerPack = getLineUnitCostPerPack(item, stock, recipePricing);
        const autoFreeCartons = getAutoDiscountCartons(item, discountRuleMap, stock);
        return acc + getLinePricingBreakdown(
            item,
            recipeDefault,
            unitCostPerPack,
            pricingMode,
            autoFreeCartons,
            marginPercent,
            recipePricing?.invoicePricePerPack,
        ).profit;
    }, 0));
}

// Free cartons from a scheme, or free packs on a loose line of a product with no cartons.
function getAutoDiscountCartons(
    item: ItemFormValue,
    discountRuleMap?: Map<string, any[]>,
    stock?: StockItem | null,
): number {
    const ruleQuantity = getDistributorRuleQuantity({
        unitType: item.unitType,
        numberOfCartons: item.numberOfCartons,
        numberOfUnits: item.numberOfUnits,
        looseOnly: Boolean(stock) && isLooseOnlyRecipe(stock?.recipe?.containersPerCarton),
    });
    if (ruleQuantity <= 0 || !item.recipeId || !discountRuleMap) {
        return 0;
    }

    return getApplicableDistributorFreeCartons({
        rules: discountRuleMap.get(item.recipeId) ?? [],
        recipeId: item.recipeId,
        numberOfCartons: ruleQuantity,
        manualFreeCartons: item.discountCartons || 0,
    }).freeCartons;
}
