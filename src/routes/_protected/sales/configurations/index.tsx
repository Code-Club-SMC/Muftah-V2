import { createFileRoute } from "@tanstack/react-router";
import { isLooseOnlyRecipe } from "@/lib/sales/distributor-discount-rules";
import { Suspense, useState, useMemo, useEffect } from "react";
import { GenericLoader } from "@/components/custom/generic-loader";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useCreateDiscountRule,
  useUpdateDiscountRule,
  useDeleteDiscountRule,
  useGetDiscountRules,
  useGetDiscountRuleHistory,
} from "@/hooks/sales/use-discount-rules";
import {
  getCustomersByTypeFn,
  getRecipesFn,
} from "@/server-functions/sales/sales-config-fn";
import {
  useGetCommissionTiers,
  useCreateCommissionTier,
  useDeleteCommissionTier,
} from "@/hooks/sales/use-order-booker-commission";
import { useGetOrderBookers } from "@/hooks/sales/use-sales-people";
import {
  getActiveTadaRateFn,
  listTadaRatesFn,
  listEmployeeTadaRatesFn,
  clearEmployeeTadaRateFn,
  setTadaRateFn,
  updateTadaRateFn,
} from "@/server-functions/hr/rates/tada-rates-fn";
import { useGetDrivers } from "@/hooks/sales/use-driver-trips";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Trash2, Plus, Settings, Car, Pencil, Search, Archive, History, Clock, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { DatePicker } from "@/components/custom/date-picker";
import { DiscountGroupDialog } from "@/components/sales/discount-groups/discount-group-dialog";
import { DiscountGroupPanel } from "@/components/sales/discount-groups/discount-group-panel";
import { useDiscountGroups } from "@/hooks/sales/use-discount-groups";
import { useViewerAccess } from "@/hooks/use-viewer-access";
import { hasPermission } from "@/lib/rbac";
import { discountGroupFor } from "@/lib/sales/discount-groups";
import { RecipeRatesTab } from "@/components/sales/recipe-rates/recipe-rates-tab";
import { CompanyDetailsSettings } from "@/components/sales/company-details-settings";
import { ReturnReasonsSettings } from "@/components/sales/returns/return-reasons-settings";

const PKR = (v: number) =>
  `PKR ${v.toLocaleString("en-PK", { minimumFractionDigits: 2 })}`;

export const Route = createFileRoute("/_protected/sales/configurations/")({
  loader: async ({ context }) => {
    void context.queryClient.prefetchQuery({
      queryKey: ["active-tada-rate"],
      queryFn: () => getActiveTadaRateFn(),
    });
    void context.queryClient.prefetchQuery({
      queryKey: ["tada-rate-history"],
      queryFn: () => listTadaRatesFn(),
    });
  },
  component: SalesConfigurationsPage,
});

function SalesConfigurationsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-3xl font-bold tracking-tight">Sales Configurations</h2>
        <p className="text-muted-foreground mt-1">
          Manage discount rules, TADA rates, commission tiers, and company details.
        </p>
      </div>
      <Separator />
      <Suspense fallback={<GenericLoader title="Loading Configurations" description="Fetching settings..." />}>
        <ConfigurationsContent />
      </Suspense>
    </div>
  );
}

function ConfigurationsContent() {
  return (
    <Tabs defaultValue="discount" className="w-full">
      <TabsList className="mb-4">
        <TabsTrigger value="discount">Discount</TabsTrigger>
        <TabsTrigger value="tada">TADA Rate</TabsTrigger>
        <TabsTrigger value="commissions">Commission Tiers</TabsTrigger>
        <TabsTrigger value="rates">Recipe Rates</TabsTrigger>
        <TabsTrigger value="return-reasons">Return Reasons</TabsTrigger>
        <TabsTrigger value="company">Company Details</TabsTrigger>
      </TabsList>

      <TabsContent value="discount">
        <DiscountTab />
      </TabsContent>

      <TabsContent value="tada">
        <TadaRateTab />
      </TabsContent>

      <TabsContent value="commissions">
        <CommissionTiersTab />
      </TabsContent>

      <TabsContent value="rates">
        <RecipeRatesTab />
      </TabsContent>

      <TabsContent value="return-reasons">
        <ReturnReasonsSettings />
      </TabsContent>

      <TabsContent value="company">
        <CompanyDetailsSettings />
      </TabsContent>
    </Tabs>
  );
}

// ── Discount Tab ──
function DiscountTab() {
  // "all", "group:<id>" or a distributor's id.
  const [selectedDistributorId, setSelectedDistributorId] = useState<string>("all");
  const [creatingGroup, setCreatingGroup] = useState(false);
  const { data: viewer } = useViewerAccess();
  const canManageGroups = !!viewer && hasPermission(viewer.permissions, "sales.config.manage");
  const { data: groups = [], isSuccess: groupsLoaded, error: groupsError } = useDiscountGroups();
  const activeGroup = groups.find((group) => `group:${group.id}` === selectedDistributorId);
  const [showInactive, setShowInactive] = useState<boolean>(false);
  const [editingRule, setEditingRule] = useState<any | null>(null);
  const [historyTarget, setHistoryTarget] = useState<{
    customerId: string;
    recipeId?: string;
    customerName?: string;
    recipeName?: string;
  } | null>(null);

  const filters = useMemo(() => {
    const f: { customerId?: string; includeInactive?: boolean } = {
      includeInactive: showInactive,
    };
    if (selectedDistributorId !== "all" && !selectedDistributorId.startsWith("group:")) {
      f.customerId = selectedDistributorId;
    }
    return f;
  }, [selectedDistributorId, showInactive]);

  const { data: rules, isLoading } = useGetDiscountRules(filters);
  const deleteMutation = useDeleteDiscountRule();
  const updateMutation = useUpdateDiscountRule();

  const { data: distributors } = useQuery({
    queryKey: ["distributors-for-discount-filter"],
    queryFn: () => getCustomersByTypeFn({ data: { customerType: "distributor", page: 1, limit: 500 } }),
  });

  const distributorOptions: { id: string; name: string }[] = (distributors?.data ?? []).map((d: any) => ({ id: d.id, name: d.name }));

  const handleArchive = (id: string) => {
    deleteMutation.mutate(
      { data: { id } },
      {
        onSuccess: () => toast.success("Discount rule archived"),
        onError: (err: any) => toast.error(err.message || "Failed to archive rule"),
      }
    );
  };

  const handleReactivate = (id: string) => {
    updateMutation.mutate(
      { data: { id, isActive: true, effectiveTo: null } },
      {
        onSuccess: () => toast.success("Discount rule reactivated"),
        onError: (err: any) => toast.error(err.message || "Failed to reactivate rule"),
      }
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold">Distributor Discount Rules</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Configure free unit rules per distributor and item, or for a group of distributors at once. Historical edits and archived rules are preserved in the timeline.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant={showInactive ? "secondary" : "outline"}
            size="sm"
            onClick={() => setShowInactive(!showInactive)}
            className="text-xs h-8"
          >
            <History className="size-3.5 mr-1.5" />
            {showInactive ? "Viewing All (Incl. Archived)" : "View Timeline & Archives"}
          </Button>
          {canManageGroups && (
            <Button variant="outline" size="sm" onClick={() => setCreatingGroup(true)} disabled={!groupsLoaded || !distributors}>
              <Plus className="size-4 mr-1.5" />
              New group
            </Button>
          )}
          <AddDiscountRuleDialog />
        </div>
      </div>

      {/* Filter by distributor, or open a group */}
      <div className="flex items-center gap-3">
        <div className="w-64">
          <Select value={selectedDistributorId} onValueChange={setSelectedDistributorId}>
            <SelectTrigger className="h-8 text-xs" aria-label="Distributor or group">
              <SelectValue placeholder="All Distributors" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Distributors</SelectItem>
              {groups.length > 0 && (
                <SelectGroup>
                  <SelectLabel>Groups</SelectLabel>
                  {groups.map((group) => (
                    <SelectItem key={group.id} value={`group:${group.id}`}>
                      {group.name} ({group.members.length})
                    </SelectItem>
                  ))}
                </SelectGroup>
              )}
              <SelectGroup>
                <SelectLabel>Distributors</SelectLabel>
                {distributorOptions.map((d) => {
                  const inGroups = groups.filter((group) => group.members.some((member) => member.id === d.id));
                  return (
                    <SelectItem key={d.id} value={d.id}>
                      {d.name}{inGroups.length ? ` · ${inGroups.map((group) => group.name).join(", ")}` : ""}
                    </SelectItem>
                  );
                })}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
        {selectedDistributorId !== "all" && (
          <Button variant="ghost" size="sm" onClick={() => setSelectedDistributorId("all")} className="h-8 text-xs">
            Reset Filter
          </Button>
        )}
      </div>

      {groupsError && (
        <p role="alert" className="text-sm text-destructive">Could not load discount groups. {groupsError.message}</p>
      )}

      {creatingGroup && (
        <DiscountGroupDialog
          group={null}
          groups={groups}
          distributors={distributorOptions}
          onClose={() => setCreatingGroup(false)}
          onSaved={(id) => {
            setCreatingGroup(false);
            setSelectedDistributorId(`group:${id}`);
          }}
        />
      )}

      {activeGroup && (
        <DiscountGroupPanel
          key={activeGroup.id}
          group={activeGroup}
          groups={groups}
          distributors={distributorOptions}
          canManage={canManageGroups && !!distributors}
          onDeleted={() => setSelectedDistributorId("all")}
        />
      )}

      {!activeGroup && <div className="rounded-xl border border-border/60 bg-card overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="text-[11px]">Distributor</TableHead>
              <TableHead className="text-[11px]">Item / Recipe</TableHead>
              <TableHead className="text-[11px] text-right">Buy Qty</TableHead>
              <TableHead className="text-[11px] text-right">Free Qty</TableHead>
              <TableHead className="text-[11px]">Status</TableHead>
              <TableHead className="text-[11px]">Timeline / Effective</TableHead>
              <TableHead className="text-[11px] text-right w-[120px]">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow>
                <TableCell colSpan={7} className="text-center text-muted-foreground py-10 text-sm">
                  Loading discount rules...
                </TableCell>
              </TableRow>
            ) : !rules?.length ? (
              <TableRow>
                <TableCell colSpan={7} className="text-center text-muted-foreground py-10 text-sm">
                  No discount rules found.
                </TableCell>
              </TableRow>
            ) : (
              rules.map((r: any) => {
                const now = new Date();
                const isExpired = r.effectiveTo && new Date(r.effectiveTo) < now;
                const isArchived = !r.isActive;
                // A group decides this recipe for the distributor, so it is changed on the group.
                const sharedGroup = discountGroupFor(groups, r.customerId, r.recipeId);

                return (
                  <TableRow key={r.id} className={isArchived ? "bg-muted/20 text-muted-foreground" : undefined}>
                    <TableCell className="text-sm font-medium">{r.customer?.name || "N/A"}</TableCell>
                    <TableCell className="text-sm">
                      <span className="flex items-center gap-2">
                        {r.recipe?.name || "All Items"}
                        {sharedGroup && r.isActive && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-5 px-1.5 text-[10px]"
                            title={`Open the group ${sharedGroup.name}`}
                            onClick={() => setSelectedDistributorId(`group:${sharedGroup.id}`)}
                          >
                            {sharedGroup.name}
                          </Button>
                        )}
                      </span>
                    </TableCell>
                    <TableCell className="text-sm text-right tabular-nums font-semibold">{r.quantityThreshold} {ruleUnitLabel(r.recipe)}</TableCell>
                    <TableCell className="text-sm text-right tabular-nums text-emerald-600 font-semibold">{r.freeUnits} {ruleUnitLabel(r.recipe)}</TableCell>
                    <TableCell>
                      {isArchived ? (
                        <Badge variant="outline" className="text-[10px] bg-muted/50 text-muted-foreground border-muted-foreground/30">
                          Archived
                        </Badge>
                      ) : isExpired ? (
                        <Badge variant="secondary" className="text-[10px] bg-amber-500/10 text-amber-600 border-amber-500/20">
                          Expired
                        </Badge>
                      ) : (
                        <Badge variant="default" className="text-[10px] bg-emerald-600">
                          Active
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      <div className="flex items-center gap-1">
                        <Clock className="size-3 text-muted-foreground/60" />
                        <span>
                          {format(new Date(r.effectiveFrom), "dd MMM yyyy")}
                          {r.effectiveTo ? ` → ${format(new Date(r.effectiveTo), "dd MMM yyyy")}` : " → Present"}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-7 text-primary hover:text-primary"
                          title="View Edit Timeline History"
                          onClick={() => setHistoryTarget({
                            customerId: r.customerId,
                            recipeId: r.recipeId,
                            customerName: r.customer?.name,
                            recipeName: r.recipe?.name,
                          })}
                        >
                          <History className="size-3.5" />
                        </Button>
                        {!sharedGroup && <Button
                          variant="ghost"
                          size="icon"
                          className="size-7"
                          title="Edit Rule"
                          onClick={() => setEditingRule(r)}
                        >
                          <Pencil className="size-3.5" />
                        </Button>}
                        {sharedGroup ? null : r.isActive ? (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-7 text-muted-foreground hover:text-destructive"
                            title="Archive Rule (Soft Delete)"
                            onClick={() => handleArchive(r.id)}
                            disabled={deleteMutation.isPending}
                          >
                            <Archive className="size-3.5" />
                          </Button>
                        ) : (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-7 text-emerald-600 hover:text-emerald-700"
                            title="Reactivate Rule"
                            onClick={() => handleReactivate(r.id)}
                            disabled={updateMutation.isPending}
                          >
                            <RotateCcw className="size-3.5" />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>}

      {editingRule && (
        <EditDiscountRuleDialog
          rule={editingRule}
          open={!!editingRule}
          onOpenChange={(open) => { if (!open) setEditingRule(null); }}
        />
      )}

      {historyTarget && (
        <RuleHistoryDialog
          customerId={historyTarget.customerId}
          recipeId={historyTarget.recipeId}
          customerName={historyTarget.customerName}
          recipeName={historyTarget.recipeName}
          open={!!historyTarget}
          onOpenChange={(open) => { if (!open) setHistoryTarget(null); }}
        />
      )}
    </div>
  );
}

/** Rules count cartons, or packs for a product that has no cartons. */
function ruleUnitLabel(recipe?: { containersPerCarton?: number | string | null } | null) {
  return recipe && isLooseOnlyRecipe(recipe.containersPerCarton) ? "packs" : "cartons";
}

function RuleQuantityFields({
  unit,
  quantityThreshold,
  freeUnits,
  onChange,
}: {
  unit: string;
  quantityThreshold: string;
  freeUnits: string;
  onChange: (patch: { quantityThreshold?: string; freeUnits?: string }) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <div className="space-y-1.5">
        <Label>Buy Qty ({unit})</Label>
        <Input
          type="number"
          min="1"
          value={quantityThreshold}
          onChange={(e) => onChange({ quantityThreshold: e.target.value })}
        />
      </div>
      <div className="space-y-1.5">
        <Label>Free Qty ({unit})</Label>
        <Input
          type="number"
          min="1"
          value={freeUnits}
          onChange={(e) => onChange({ freeUnits: e.target.value })}
        />
      </div>
    </div>
  );
}

function RuleHistoryDialog({
  customerId,
  recipeId,
  customerName,
  recipeName,
  open,
  onOpenChange,
}: {
  customerId: string;
  recipeId?: string;
  customerName?: string;
  recipeName?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data: history, isLoading } = useGetDiscountRuleHistory(customerId, recipeId, open);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History className="size-4 text-primary" />
            <span>Discount Rule Edit Timeline</span>
          </DialogTitle>
          <p className="text-xs text-muted-foreground mt-1">
            Complete timeline history of rules and edits for <strong className="text-foreground">{customerName || "Distributor"}</strong> – {recipeName || "All Items"}.
          </p>
        </DialogHeader>

        <div className="py-2 max-h-[420px] overflow-y-auto pr-1 space-y-4">
          {isLoading ? (
            <div className="text-center text-muted-foreground py-8 text-sm">Loading history timeline...</div>
          ) : !history?.length ? (
            <div className="text-center text-muted-foreground py-8 text-sm">No edit history recorded yet.</div>
          ) : (
            <div className="relative border-l-2 border-border/80 ml-3 pl-4 space-y-5">
              {history.map((h: any, idx: number) => {
                const now = new Date();
                const isCurrent = h.isActive && (!h.effectiveTo || new Date(h.effectiveTo) >= now);
                

                return (
                  <div key={h.id} className="relative group">
                    {/* Timeline dot */}
                    <div
                      className={`absolute -left-[23px] top-1 size-3.5 rounded-full border-2 bg-background ${
                        isCurrent
                          ? "border-emerald-500 bg-emerald-500/20"
                          : "border-muted-foreground/40 bg-muted/40"
                      }`}
                    />

                    <div className="space-y-1 bg-muted/30 p-3 rounded-lg border border-border/50">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-foreground">
                            {idx === 0 ? "Latest Version" : `Version ${history.length - idx}`}
                          </span>
                          {isCurrent ? (
                            <Badge variant="default" className="text-[10px] bg-emerald-600">
                              Active Current
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-[10px] bg-muted/50 text-muted-foreground">
                              Archived / Past
                            </Badge>
                          )}
                        </div>
                        <span className="text-[11px] text-muted-foreground">
                          {format(new Date(h.createdAt), "dd MMM yyyy HH:mm")}
                        </span>
                      </div>

                      <div className="text-sm font-medium pt-1">
                        Buy <span className="font-bold text-foreground">{h.quantityThreshold} {ruleUnitLabel(h.recipe)}</span> → Get{" "}
                        <span className="font-bold text-emerald-600">{h.freeUnits} free {ruleUnitLabel(h.recipe)}</span>
                      </div>

                      <div className="flex items-center gap-1.5 text-xs text-muted-foreground pt-1">
                        <Clock className="size-3 text-muted-foreground/70" />
                        <span>
                          Effective: {format(new Date(h.effectiveFrom), "dd MMM yyyy")}
                          {h.effectiveTo ? ` → ${format(new Date(h.effectiveTo), "dd MMM yyyy HH:mm")}` : " → Present"}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function AddDiscountRuleDialog() {
  const [open, setOpen] = useState(false);
  const createMutation = useCreateDiscountRule();
  const [form, setForm] = useState({
    customerId: "",
    recipeId: "",
    quantityThreshold: "",
    freeUnits: "",
  });

  const { data: distributors } = useQuery({
    queryKey: ["distributors-for-discount"],
    queryFn: () => getCustomersByTypeFn({ data: { customerType: "distributor", page: 1, limit: 200 } }),
  });

  const { data: recipesList } = useQuery({
    queryKey: ["all-recipes"],
    queryFn: () => getRecipesFn(),
  });

  const handleSubmit = () => {
    if (!form.customerId || !form.recipeId || !form.quantityThreshold || !form.freeUnits) {
      toast.error("All fields are required");
      return;
    }
    createMutation.mutate(
      {
        data: {
          customerId: form.customerId,
          recipeId: form.recipeId,
          ruleType: "free_units",
          quantityThreshold: Number(form.quantityThreshold),
          freeUnits: Number(form.freeUnits),
        },
      },
      {
        onSuccess: () => {
          setOpen(false);
          toast.success("Discount rule created");
          setForm({ customerId: "", recipeId: "", quantityThreshold: "", freeUnits: "" });
        },
        onError: (error) => {
          toast.error(error.message || "Failed to create discount rule");
        },
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus className="size-4 mr-1.5" />
          Add Rule
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New Discount Rule</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 pt-2">
          <div className="space-y-1.5">
            <Label>Distributor</Label>
            <Select value={form.customerId} onValueChange={(v) => setForm((f) => ({ ...f, customerId: v }))}>
              <SelectTrigger className="w-full">
                <SelectValue placeholder="Select distributor" />
              </SelectTrigger>
              <SelectContent>
                {distributors?.data?.map((d: any) => (
                  <SelectItem key={d.id} value={d.id}>
                    {d.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Item / Recipe</Label>
            <Select value={form.recipeId} onValueChange={(v) => setForm((f) => ({ ...f, recipeId: v }))}>
              <SelectTrigger className="w-full">
                <SelectValue placeholder="Select item" />
              </SelectTrigger>
              <SelectContent>
                {recipesList?.map((r: any) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <RuleQuantityFields
            unit={ruleUnitLabel(recipesList?.find((r: any) => r.id === form.recipeId))}
            quantityThreshold={form.quantityThreshold}
            freeUnits={form.freeUnits}
            onChange={(patch) => setForm((f) => ({ ...f, ...patch }))}
          />
          <Button className="w-full" onClick={handleSubmit} disabled={createMutation.isPending}>
            Create Rule
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function EditDiscountRuleDialog({
  rule,
  open,
  onOpenChange,
}: {
  rule: any;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const updateMutation = useUpdateDiscountRule();
  const [form, setForm] = useState({
    customerId: rule?.customerId || "",
    recipeId: rule?.recipeId || "",
    quantityThreshold: String(rule?.quantityThreshold ?? ""),
    freeUnits: String(rule?.freeUnits ?? ""),
    effectiveFrom: rule?.effectiveFrom ? new Date(rule.effectiveFrom) : new Date(),
    effectiveTo: rule?.effectiveTo ? new Date(rule.effectiveTo) : (null as Date | null),
    isActive: rule?.isActive ?? true,
  });

  useEffect(() => {
    if (rule) {
      setForm({
        customerId: rule.customerId || "",
        recipeId: rule.recipeId || "",
        quantityThreshold: String(rule.quantityThreshold ?? ""),
        freeUnits: String(rule.freeUnits ?? ""),
        effectiveFrom: rule.effectiveFrom ? new Date(rule.effectiveFrom) : new Date(),
        effectiveTo: rule.effectiveTo ? new Date(rule.effectiveTo) : null,
        isActive: rule.isActive ?? true,
      });
    }
  }, [rule]);

  const { data: distributors } = useQuery({
    queryKey: ["distributors-for-discount"],
    queryFn: () => getCustomersByTypeFn({ data: { customerType: "distributor", page: 1, limit: 200 } }),
  });

  const { data: recipesList } = useQuery({
    queryKey: ["all-recipes"],
    queryFn: () => getRecipesFn(),
  });

  const handleSubmit = () => {
    if (!form.customerId || !form.recipeId || !form.quantityThreshold || !form.freeUnits) {
      toast.error("Distributor, recipe, buy qty and free units are required");
      return;
    }

    updateMutation.mutate(
      {
        data: {
          id: rule.id,
          customerId: form.customerId,
          recipeId: form.recipeId,
          quantityThreshold: Number(form.quantityThreshold),
          freeUnits: Number(form.freeUnits),
          effectiveFrom: format(form.effectiveFrom, "yyyy-MM-dd"),
          effectiveTo: form.effectiveTo ? format(form.effectiveTo, "yyyy-MM-dd") : null,
          isActive: form.isActive,
        },
      },
      {
        onSuccess: () => {
          onOpenChange(false);
          toast.success("Discount rule updated");
        },
        onError: (error: any) => {
          toast.error(error.message || "Failed to update discount rule");
        },
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit Discount Rule</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 pt-2">
          <div className="space-y-1.5">
            <Label>Distributor</Label>
            <Select value={form.customerId} onValueChange={(v) => setForm((f) => ({ ...f, customerId: v }))}>
              <SelectTrigger className="w-full">
                <SelectValue placeholder="Select distributor" />
              </SelectTrigger>
              <SelectContent>
                {distributors?.data?.map((d: any) => (
                  <SelectItem key={d.id} value={d.id}>
                    {d.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label>Item / Recipe</Label>
            <Select value={form.recipeId} onValueChange={(v) => setForm((f) => ({ ...f, recipeId: v }))}>
              <SelectTrigger className="w-full">
                <SelectValue placeholder="Select item" />
              </SelectTrigger>
              <SelectContent>
                {recipesList?.map((r: any) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <RuleQuantityFields
            unit={ruleUnitLabel(recipesList?.find((r: any) => r.id === form.recipeId) ?? rule?.recipe)}
            quantityThreshold={form.quantityThreshold}
            freeUnits={form.freeUnits}
            onChange={(patch) => setForm((f) => ({ ...f, ...patch }))}
          />

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Effective From</Label>
              <DatePicker
                date={form.effectiveFrom}
                onChange={(d) => d && setForm((f) => ({ ...f, effectiveFrom: d }))}
                className="w-full"
              />
            </div>
            <div className="space-y-1.5">
              <Label>Effective To (Optional)</Label>
              <DatePicker
                date={form.effectiveTo ?? undefined}
                onChange={(d) => setForm((f) => ({ ...f, effectiveTo: d ?? null }))}
                className="w-full"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Rule Status</Label>
            <Select
              value={form.isActive ? "active" : "archived"}
              onValueChange={(v) => setForm((f) => ({ ...f, isActive: v === "active" }))}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="archived">Archived</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <Button className="w-full" onClick={handleSubmit} disabled={updateMutation.isPending}>
            Update Rule
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── TADA Rate Tab ──
type TadaPerson = {
  key: string;
  name: string;
  roles: string[];
  employeeId: string | null;
};

function TadaRateTab() {
  const { data: activeRate } = useQuery({
    queryKey: ["active-tada-rate"],
    queryFn: () => getActiveTadaRateFn(),
  });

  const { data: history } = useQuery({
    queryKey: ["tada-rate-history"],
    queryFn: () => listTadaRatesFn(),
  });

  const { data: employeeRates } = useQuery({
    queryKey: ["employee-tada-rates"],
    queryFn: () => listEmployeeTadaRatesFn(),
  });

  const { data: drivers } = useGetDrivers("active");
  const { data: orderBookers } = useGetOrderBookers("active");

  const [open, setOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [ratePerKm, setRatePerKm] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState<Date>(new Date());
  const [editRatePerKm, setEditRatePerKm] = useState("");
  const [editEffectiveFrom, setEditEffectiveFrom] = useState<Date>(new Date());
  const [editRemarks, setEditRemarks] = useState("");
  const [employeeTarget, setEmployeeTarget] = useState<TadaPerson | null>(null);
  const [employeeRate, setEmployeeRate] = useState("");
  const [employeeEffectiveFrom, setEmployeeEffectiveFrom] = useState<Date>(new Date());
  const [peopleSearch, setPeopleSearch] = useState("");
  const qc = useQueryClient();

  const invalidateRates = () => {
    qc.invalidateQueries({ queryKey: ["active-tada-rate"] });
    qc.invalidateQueries({ queryKey: ["tada-rate-history"] });
    qc.invalidateQueries({ queryKey: ["employee-tada-rates"] });
    qc.invalidateQueries({ queryKey: ["tadaRate"] });
  };

  const setRateMutation = useMutation({
    mutationFn: setTadaRateFn,
    onSuccess: () => {
      invalidateRates();
      setOpen(false);
      setRatePerKm("");
      setEffectiveFrom(new Date());
      toast.success("Default TADA rate saved");
    },
    onError: (e: Error) => toast.error(e.message || "Failed to save rate"),
  });

  const setEmployeeRateMutation = useMutation({
    mutationFn: setTadaRateFn,
    onSuccess: () => {
      invalidateRates();
      setEmployeeTarget(null);
      toast.success("Employee TADA rate saved");
    },
    onError: (e: Error) => toast.error(e.message || "Failed to save rate"),
  });

  const clearEmployeeRateMutation = useMutation({
    mutationFn: clearEmployeeTadaRateFn,
    onSuccess: () => {
      invalidateRates();
      toast.success("Employee now uses the default rate");
    },
    onError: (e: Error) => toast.error(e.message || "Failed to remove rate"),
  });

  const updateRateMutation = useMutation({
    mutationFn: updateTadaRateFn,
    onSuccess: () => {
      invalidateRates();
      setEditOpen(false);
      toast.success("TADA rate updated");
    },
    onError: (e: Error) => toast.error(e.message || "Failed to update rate"),
  });

  const handleEditOpen = () => {
    if (activeRate) {
      setEditRatePerKm(activeRate.ratePerKm.toString());
      setEditEffectiveFrom(new Date(activeRate.effectiveFrom));
      setEditRemarks(activeRate.remarks || "");
      setEditOpen(true);
    }
  };

  // Drivers and order bookers are the people who earn TA/DA on trips.
  // One row per HR employee; people not linked to HR get their own row.
  const people = useMemo<TadaPerson[]>(() => {
    const map = new Map<string, TadaPerson>();
    const add = (id: string, name: string, role: string, employeeId: string | null) => {
      const key = employeeId ?? `${role}:${id}`;
      const existing = map.get(key);
      if (existing) {
        if (!existing.roles.includes(role)) existing.roles.push(role);
      } else {
        map.set(key, { key, name, roles: [role], employeeId });
      }
    };
    (drivers ?? []).forEach((d: any) => add(d.id, d.name, "Driver", d.employeeId ?? null));
    (orderBookers ?? []).forEach((ob: any) => add(ob.id, ob.name, "Order Booker", ob.employeeId ?? null));
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [drivers, orderBookers]);

  const rateByEmployee = useMemo(
    () => new Map((employeeRates ?? []).map((r: any) => [r.employeeId as string, r])),
    [employeeRates],
  );

  const filteredPeople = useMemo(() => {
    const q = peopleSearch.trim().toLowerCase();
    if (!q) return people;
    return people.filter((p) => p.name.toLowerCase().includes(q));
  }, [people, peopleSearch]);

  const openEmployeeDialog = (person: TadaPerson) => {
    const own = person.employeeId ? rateByEmployee.get(person.employeeId) : undefined;
    setEmployeeRate(own ? String(Number(own.ratePerKm)) : "");
    setEmployeeEffectiveFrom(new Date());
    setEmployeeTarget(person);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold">TA/DA Rate Configuration</h3>
          <p className="text-sm text-muted-foreground">
            Give each employee their own rate per KM. Anyone without their own rate uses the default rate.
          </p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button size="sm">
              <Settings className="size-4 mr-1.5" />
              Set Default Rate
            </Button>
          </DialogTrigger>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Set Default TA/DA Rate</DialogTitle>
            </DialogHeader>
            <div className="space-y-4 pt-2">
              <p className="text-sm text-muted-foreground">
                Used for every employee who does not have their own rate.
              </p>
              <div className="space-y-1.5">
                <Label>Rate per KM (PKR)</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={ratePerKm}
                  onChange={(e) => setRatePerKm(e.target.value)}
                  placeholder="0.00"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Effective From</Label>
                <DatePicker
                  date={effectiveFrom}
                  onChange={(d) => d && setEffectiveFrom(d)}
                  className="w-full"
                />
              </div>
              <Button
                className="w-full"
                onClick={() =>
                  setRateMutation.mutate({
                    data: {
                      ratePerKm: Number(ratePerKm),
                      effectiveFrom: format(effectiveFrom, "yyyy-MM-dd"),
                    },
                  })
                }
                disabled={setRateMutation.isPending || !(Number(ratePerKm) > 0)}
              >
                Save Rate
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="p-4 rounded-xl border bg-card">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-1.5">
              <Car className="size-3.5 text-emerald-600" />
              <p className="text-[10px] font-semibold uppercase text-muted-foreground">Default Rate</p>
            </div>
            {activeRate && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2"
                onClick={handleEditOpen}
              >
                <Pencil className="size-3 mr-1" />
                Edit
              </Button>
            )}
          </div>
          <p className="text-2xl font-bold tabular-nums text-emerald-700">
            {activeRate ? PKR(Number(activeRate.ratePerKm)) : "Not Set"}
          </p>
          <p className="text-xs text-muted-foreground mt-1">
            Effective from {activeRate ? format(new Date(activeRate.effectiveFrom), "dd MMM yyyy") : "—"}
          </p>
        </div>
        <div className="p-4 rounded-xl border bg-card">
          <div className="flex items-center gap-1.5 mb-2">
            <Car className="size-3.5 text-primary" />
            <p className="text-[10px] font-semibold uppercase text-muted-foreground">Own Rates</p>
          </div>
          <p className="text-2xl font-bold tabular-nums">{employeeRates?.length ?? 0}</p>
          <p className="text-xs text-muted-foreground mt-1">
            employees with their own rate
          </p>
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h4 className="text-sm font-semibold">Rate per Employee</h4>
          <div className="relative w-64">
            <Search className="size-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={peopleSearch}
              onChange={(e) => setPeopleSearch(e.target.value)}
              placeholder="Search by name"
              className="h-8 pl-8 text-sm"
            />
          </div>
        </div>
        <div className="rounded-xl border border-border/60 bg-card overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-[11px]">Name</TableHead>
                <TableHead className="text-[11px]">Role</TableHead>
                <TableHead className="text-[11px]">Rate per KM</TableHead>
                <TableHead className="text-[11px]">Effective From</TableHead>
                <TableHead className="text-[11px] text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!filteredPeople.length ? (
                <TableRow>
                  <TableCell colSpan={5} className="text-center text-muted-foreground py-10 text-sm">
                    {people.length ? "No one matches your search." : "No active drivers or order bookers."}
                  </TableCell>
                </TableRow>
              ) : (
                filteredPeople.map((p) => {
                  const own = p.employeeId ? rateByEmployee.get(p.employeeId) : undefined;
                  return (
                    <TableRow key={p.key}>
                      <TableCell className="text-sm font-medium">{p.name}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {p.roles.map((role) => (
                            <Badge key={role} variant="outline" className="text-[10px]">{role}</Badge>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell className="text-sm tabular-nums">
                        {!p.employeeId ? (
                          <span className="text-muted-foreground">
                            {activeRate ? PKR(Number(activeRate.ratePerKm)) : "—"} (default)
                          </span>
                        ) : own ? (
                          <span className="font-semibold">{PKR(Number(own.ratePerKm))}</span>
                        ) : (
                          <span className="text-muted-foreground">
                            {activeRate ? PKR(Number(activeRate.ratePerKm)) : "Not set"} (default)
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-sm">
                        {own ? format(new Date(own.effectiveFrom), "dd MMM yyyy") : "—"}
                      </TableCell>
                      <TableCell className="text-right">
                        {!p.employeeId ? (
                          <span className="text-xs text-muted-foreground">Not linked to an HR employee</span>
                        ) : (
                          <div className="flex justify-end gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2"
                              onClick={() => openEmployeeDialog(p)}
                            >
                              <Pencil className="size-3 mr-1" />
                              {own ? "Change" : "Set Own Rate"}
                            </Button>
                            {own && (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-muted-foreground"
                                disabled={clearEmployeeRateMutation.isPending}
                                onClick={() =>
                                  clearEmployeeRateMutation.mutate({ data: { employeeId: p.employeeId! } })
                                }
                              >
                                <RotateCcw className="size-3 mr-1" />
                                Use Default
                              </Button>
                            )}
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      <div className="space-y-3">
        <h4 className="text-sm font-semibold">Default Rate History</h4>
        <div className="rounded-xl border border-border/60 bg-card overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-[11px]">Rate</TableHead>
                <TableHead className="text-[11px]">Effective From</TableHead>
                <TableHead className="text-[11px]">Status</TableHead>
                <TableHead className="text-[11px]">Set By</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!history?.length ? (
                <TableRow>
                  <TableCell colSpan={4} className="text-center text-muted-foreground py-10 text-sm">
                    No rate history.
                  </TableCell>
                </TableRow>
              ) : (
                history.map((r: any) => (
                  <TableRow key={r.id}>
                    <TableCell className="text-sm font-medium tabular-nums">{PKR(Number(r.ratePerKm))}</TableCell>
                    <TableCell className="text-sm">{format(new Date(r.effectiveFrom), "dd MMM yyyy")}</TableCell>
                    <TableCell>
                      <Badge variant={r.isActive ? "default" : "outline"} className="text-[10px]">
                        {r.isActive ? "Active" : "Inactive"}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-sm">{r.setter?.name || "—"}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      <Dialog open={!!employeeTarget} onOpenChange={(o) => !o && setEmployeeTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>TA/DA Rate for {employeeTarget?.name}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <p className="text-sm text-muted-foreground">
              New trips for this employee will use this rate instead of the default
              {activeRate ? ` (${PKR(Number(activeRate.ratePerKm))})` : ""}. Trips already logged keep their old rate.
            </p>
            <div className="space-y-1.5">
              <Label>Rate per KM (PKR)</Label>
              <Input
                type="number"
                step="0.01"
                value={employeeRate}
                onChange={(e) => setEmployeeRate(e.target.value)}
                placeholder="0.00"
                autoFocus
              />
            </div>
            <div className="space-y-1.5">
              <Label>Effective From</Label>
              <DatePicker
                date={employeeEffectiveFrom}
                onChange={(d) => d && setEmployeeEffectiveFrom(d)}
                className="w-full"
              />
            </div>
            <Button
              className="w-full"
              onClick={() =>
                employeeTarget?.employeeId &&
                setEmployeeRateMutation.mutate({
                  data: {
                    employeeId: employeeTarget.employeeId,
                    ratePerKm: Number(employeeRate),
                    effectiveFrom: format(employeeEffectiveFrom, "yyyy-MM-dd"),
                  },
                })
              }
              disabled={setEmployeeRateMutation.isPending || !(Number(employeeRate) > 0)}
            >
              Save Rate
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Edit Default TA/DA Rate</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <Label>Rate per KM (PKR)</Label>
              <Input
                type="number"
                step="0.01"
                value={editRatePerKm}
                onChange={(e) => setEditRatePerKm(e.target.value)}
                placeholder="0.00"
              />
            </div>
            <div className="space-y-1.5">
              <Label>Effective From</Label>
              <DatePicker
                date={editEffectiveFrom}
                onChange={(d) => d && setEditEffectiveFrom(d)}
                className="w-full"
              />
            </div>
            <Button
              className="w-full"
              onClick={() =>
                updateRateMutation.mutate({
                  data: {
                    id: activeRate?.id || "",
                    ratePerKm: Number(editRatePerKm),
                    effectiveFrom: format(editEffectiveFrom, "yyyy-MM-dd"),
                    remarks: editRemarks || undefined,
                  },
                })
              }
              disabled={updateRateMutation.isPending || !(Number(editRatePerKm) > 0)}
            >
              Update Rate
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Commission Tiers Tab ──
function CommissionTiersTab() {
  const { data: tiers } = useGetCommissionTiers();
  const { data: orderBookers } = useGetOrderBookers();
  const createTier = useCreateCommissionTier();
  const deleteTier = useDeleteCommissionTier();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ orderBookerId: "", minAmount: "", maxAmount: "", rate: "" });

  const handleSubmit = () => {
    createTier.mutate(
      {
        data: {
          orderBookerId: form.orderBookerId || undefined,
          minAmount: Number(form.minAmount) || 0,
          maxAmount: form.maxAmount ? Number(form.maxAmount) : null,
          rate: Number(form.rate) || 0,
        },
      },
      {
        onSuccess: () => {
          setOpen(false);
          toast.success("Commission tier created");
          setForm({ orderBookerId: "", minAmount: "", maxAmount: "", rate: "" });
        },
      },
    );
  };

  const bookerMap = new Map(orderBookers?.map((ob: any) => [ob.id, ob.name]) ?? []);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold">Commission Tiers</h3>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button size="sm"><Plus className="size-4 mr-1.5" />Add Tier</Button>
          </DialogTrigger>
          <DialogContent className="sm:max-w-md">
            <DialogHeader><DialogTitle>New Commission Tier</DialogTitle></DialogHeader>
            <div className="space-y-4 pt-2">
              <div className="space-y-1.5">
                <Label>Order Booker (optional — leave empty for global tier)</Label>
                <Select value={form.orderBookerId} onValueChange={(v) => setForm((f) => ({ ...f, orderBookerId: v }))}>
                  <SelectTrigger>
                    <SelectValue placeholder="Global tier (applies to all)" />
                  </SelectTrigger>
                  <SelectContent>
                    {(orderBookers || []).map((ob: any) => (
                      <SelectItem key={ob.id} value={ob.id}>{ob.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>Min Amount (PKR)</Label>
                  <Input type="number" value={form.minAmount} onChange={(e) => setForm((f) => ({ ...f, minAmount: e.target.value }))} />
                </div>
                <div className="space-y-1.5">
                  <Label>Max Amount (PKR)</Label>
                  <Input type="number" value={form.maxAmount} onChange={(e) => setForm((f) => ({ ...f, maxAmount: e.target.value }))} placeholder="Unlimited" />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>Rate (%)</Label>
                <Input type="number" step="0.01" value={form.rate} onChange={(e) => setForm((f) => ({ ...f, rate: e.target.value }))} />
              </div>
              <Button className="w-full" onClick={handleSubmit} disabled={createTier.isPending}>
                Create {form.orderBookerId ? "Custom" : "Global"} Tier
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <div className="rounded-xl border border-border/60 bg-card overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="text-[11px]">Order Booker</TableHead>
              <TableHead className="text-[11px]">Min Amount</TableHead>
              <TableHead className="text-[11px]">Max Amount</TableHead>
              <TableHead className="text-[11px] text-right">Rate</TableHead>
              <TableHead className="text-[11px]">Status</TableHead>
              <TableHead className="text-[11px] w-[50px]" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {!tiers?.length ? (
              <TableRow>
                <TableCell colSpan={6} className="text-center text-muted-foreground py-10 text-sm">No commission tiers found.</TableCell>
              </TableRow>
            ) : (
              tiers.map((tier: any) => (
                <TableRow key={tier.id}>
                  <TableCell className="text-sm">
                    {tier.orderBookerId ? (
                      <Badge variant="secondary" className="text-[10px]">{bookerMap.get(tier.orderBookerId) || "Custom"}</Badge>
                    ) : (
                      <span className="text-muted-foreground text-xs">Global</span>
                    )}
                  </TableCell>
                  <TableCell className="text-sm">PKR {tier.minAmount}</TableCell>
                  <TableCell className="text-sm">{tier.maxAmount ? `PKR ${tier.maxAmount}` : "Unlimited"}</TableCell>
                  <TableCell className="text-sm text-right tabular-nums">{tier.rate}%</TableCell>
                  <TableCell>
                    <Badge variant={tier.isActive ? "default" : "outline"} className="text-[10px]">{tier.isActive ? "Active" : "Inactive"}</Badge>
                  </TableCell>
                  <TableCell>
                    <Button variant="ghost" size="sm" className="h-7 text-[11px] text-rose-500" onClick={() => deleteTier.mutate({ data: { id: tier.id } })}>
                      Delete
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
