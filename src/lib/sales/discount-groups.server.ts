import { and, asc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { recipes } from "@/db/schemas/inventory-schema";
import { discountRules } from "@/db/schemas/sales-erp-schema";
import {
  customers,
  distributorDiscountGroupMembers,
  distributorDiscountGroupRules,
  distributorDiscountGroups,
} from "@/db/schemas/sales-schema";
import type { Tx } from "@/lib/inventory/material-lots.server";
import {
  checkDiscountLines,
  type CreateDiscountGroupInput,
  type DiscountChange,
  type DiscountGroup,
  type DiscountGroupPreviewInput,
  type DiscountLine,
  findDiscountClash,
  memberDiscountPlan,
  type NamedDiscountChange,
  type OpenDiscountRule,
  type UpdateDiscountGroupInput,
} from "@/lib/sales/discount-groups";
import { sameChanges } from "@/lib/sales/rate-groups";
import { lockCustomers } from "@/lib/sales/rate-groups.server";

// Lock order everywhere: the all-groups lock, the group, then customers by id.

/**
 * Every write to discount groups or to a distributor's own rule takes this one lock, so two saves
 * can't each pass the clash check and together leave a distributor with two groups for one recipe.
 */
const lockAllGroups = (tx: Tx) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext('distributor_discount_groups'))`);

async function lockGroup(tx: Tx, id: string) {
  const [group] = await tx
    .select({ id: distributorDiscountGroups.id, name: distributorDiscountGroups.name })
    .from(distributorDiscountGroups)
    .where(eq(distributorDiscountGroups.id, id))
    .for("update");
  if (!group) throw new Error("Discount group not found.");
  return group;
}

const rulesOf = (tx: Tx, groupIds: string[]) =>
  tx
    .select({
      groupId: distributorDiscountGroupRules.groupId,
      recipeId: distributorDiscountGroupRules.recipeId,
      quantityThreshold: distributorDiscountGroupRules.quantityThreshold,
      freeUnits: distributorDiscountGroupRules.freeUnits,
    })
    .from(distributorDiscountGroupRules)
    .where(inArray(distributorDiscountGroupRules.groupId, groupIds))
    .orderBy(asc(distributorDiscountGroupRules.recipeId), asc(distributorDiscountGroupRules.quantityThreshold));

/**
 * Call before changing one distributor's own rule. Refused when a group decides the discount for
 * that recipe, or the member would quietly stop matching the rest of the group.
 */
export async function assertOwnDiscountRule(tx: Tx, customerId: string, recipeId: string | null) {
  await lockAllGroups(tx);
  if (!recipeId) return;
  const [shared] = await tx
    .select({ name: distributorDiscountGroups.name, customerName: customers.name })
    .from(distributorDiscountGroupMembers)
    .innerJoin(distributorDiscountGroups, eq(distributorDiscountGroups.id, distributorDiscountGroupMembers.groupId))
    .innerJoin(customers, eq(customers.id, distributorDiscountGroupMembers.customerId))
    .innerJoin(distributorDiscountGroupRules, and(
      eq(distributorDiscountGroupRules.groupId, distributorDiscountGroupMembers.groupId),
      eq(distributorDiscountGroupRules.recipeId, recipeId),
    ))
    .where(eq(distributorDiscountGroupMembers.customerId, customerId));
  if (shared) {
    throw new Error(
      `${shared.customerName}'s discount for this recipe is shared with the group ${shared.name}. Change the group's rule instead.`,
    );
  }
}

export async function listDiscountGroupsCore(tx: Tx): Promise<DiscountGroup[]> {
  const groups = await tx
    .select({ id: distributorDiscountGroups.id, name: distributorDiscountGroups.name })
    .from(distributorDiscountGroups)
    .orderBy(asc(distributorDiscountGroups.name));
  if (!groups.length) return [];
  const members = await tx
    .select({ id: customers.id, name: customers.name, groupId: distributorDiscountGroupMembers.groupId })
    .from(distributorDiscountGroupMembers)
    .innerJoin(customers, eq(customers.id, distributorDiscountGroupMembers.customerId))
    .orderBy(asc(customers.name));
  const rules = await rulesOf(tx, groups.map((group) => group.id));
  return groups.map((group) => ({
    ...group,
    members: members.filter((m) => m.groupId === group.id).map(({ id, name }) => ({ id, name })),
    rules: rules.filter((rule) => rule.groupId === group.id).map(({ groupId: _groupId, ...rule }) => rule),
  }));
}

async function memberIdsOf(tx: Tx, groupId: string) {
  const rows = await tx
    .select({ id: distributorDiscountGroupMembers.customerId })
    .from(distributorDiscountGroupMembers)
    .where(eq(distributorDiscountGroupMembers.groupId, groupId));
  return rows.map((row) => row.id);
}

/** Refuses the save when another group one of `customerIds` is in has a rule for the same recipe. */
async function assertNoClash(
  tx: Tx,
  input: { groupId: string | null; groupName: string; rules: DiscountLine[]; customerIds: string[] },
) {
  if (!input.customerIds.length || !input.rules.length) return;
  const memberships = await tx
    .select({
      customerId: customers.id,
      customerName: customers.name,
      groupId: distributorDiscountGroups.id,
      groupName: distributorDiscountGroups.name,
    })
    .from(distributorDiscountGroupMembers)
    .innerJoin(distributorDiscountGroups, eq(distributorDiscountGroups.id, distributorDiscountGroupMembers.groupId))
    .innerJoin(customers, eq(customers.id, distributorDiscountGroupMembers.customerId))
    .where(inArray(distributorDiscountGroupMembers.customerId, input.customerIds))
    .orderBy(asc(customers.name), asc(distributorDiscountGroups.name));
  const others = memberships.filter((m) => m.groupId !== input.groupId);
  if (!others.length) return;
  const otherRules = await rulesOf(tx, [...new Set(others.map((m) => m.groupId))]);
  const names = await recipeNames(tx, input.rules.map((rule) => rule.recipeId));
  for (const customerId of new Set(others.map((m) => m.customerId))) {
    const mine = others.filter((m) => m.customerId === customerId);
    const clash = findDiscountClash({
      customerName: mine[0].customerName,
      group: { name: input.groupName, rules: input.rules },
      others: mine.map((m) => ({ name: m.groupName, rules: otherRules.filter((rule) => rule.groupId === m.groupId) })),
      recipeName: (id) => names.get(id) ?? "a recipe",
    });
    if (clash) throw new Error(clash);
  }
}

async function recipeNames(tx: Tx, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const rows = await tx.select({ id: recipes.id, name: recipes.name }).from(recipes).where(inArray(recipes.id, [...new Set(ids)]));
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** Checks a save and works out what it does to every member's own rules. Writes nothing. */
async function planSave(
  tx: Tx,
  input: { groupId: string | null; groupName: string; addIds: string[]; removeIds: string[]; rules: DiscountLine[] },
) {
  checkDiscountLines(input.rules);
  const before = input.groupId ? await memberIdsOf(tx, input.groupId) : [];
  const stayingIds = before.filter((id) => !input.removeIds.includes(id));
  const ids = [...new Set([...stayingIds, ...input.addIds])];
  const found = ids.length ? await lockCustomers(tx, ids) : [];
  const joiners = found.filter((customer) => input.addIds.includes(customer.id));
  if (joiners.length !== new Set(input.addIds).size || joiners.some((c) => c.customerType !== "distributor")) {
    throw new Error("Only distributors can join a discount group.");
  }
  await assertNoClash(tx, { ...input, customerIds: ids });

  const now = new Date();
  const previous = input.groupId ? await rulesOf(tx, [input.groupId]) : [];
  const open = ids.length
    ? await tx
        .select()
        .from(discountRules)
        .where(and(
          inArray(discountRules.customerId, ids),
          eq(discountRules.ruleType, "free_units"),
          eq(discountRules.isActive, true),
          or(isNull(discountRules.effectiveTo), gte(discountRules.effectiveTo, now)),
        ))
    : [];
  const plans = ids.map((customerId) =>
    memberDiscountPlan({
      customerId,
      current: open.filter((rule) => rule.customerId === customerId && rule.recipeId) as OpenDiscountRule[],
      target: input.rules,
      // A joiner never had the group's old rules, so nothing is taken off them.
      removed: stayingIds.includes(customerId) ? previous.map((rule) => rule.recipeId) : [],
      now,
    }));
  return {
    now,
    found,
    changes: plans.flatMap((plan) => plan.changes),
    archiveIds: plans.flatMap((plan) => plan.archiveIds),
    inserts: plans.flatMap((plan) => plan.inserts),
  };
}

type SavePlan = Awaited<ReturnType<typeof planSave>>;

function assertSeen(plan: SavePlan, seen: DiscountChange[]) {
  if (!sameChanges(plan.changes, seen)) {
    throw new Error("Discounts changed since you checked. Look at the list again.");
  }
}

/** Replaces the group's rule list, then brings members' own rules in line. Old rules are archived, never deleted. */
async function applySave(tx: Tx, groupId: string, input: { addIds: string[]; rules: DiscountLine[] }, plan: SavePlan) {
  await tx.delete(distributorDiscountGroupRules).where(eq(distributorDiscountGroupRules.groupId, groupId));
  if (input.rules.length) {
    await tx.insert(distributorDiscountGroupRules).values(input.rules.map((rule) => ({ groupId, ...rule })));
  }
  if (plan.archiveIds.length) {
    await tx
      .update(discountRules)
      .set({ isActive: false, effectiveTo: plan.now, updatedAt: plan.now })
      .where(inArray(discountRules.id, plan.archiveIds));
  }
  if (plan.inserts.length) {
    await tx.insert(discountRules).values(
      plan.inserts.map((rule) => ({ ...rule, ruleType: "free_units", effectiveFrom: plan.now, isActive: true })),
    );
  }
  if (input.addIds.length) {
    await tx
      .insert(distributorDiscountGroupMembers)
      .values(input.addIds.map((customerId) => ({ groupId, customerId })))
      .onConflictDoNothing();
  }
}

async function refuseTakenName<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    const constraint = (error as { cause?: { constraint?: string } }).cause?.constraint;
    if (constraint === "distributor_discount_groups_name_unique") {
      throw new Error("A group with this name already exists.");
    }
    throw error;
  }
}

/** Discounts that would change for a new group (no `groupId`) or an existing one. */
export async function previewDiscountGroupCore(tx: Tx, input: DiscountGroupPreviewInput): Promise<NamedDiscountChange[]> {
  const group = input.groupId ? await lockGroup(tx, input.groupId) : null;
  const plan = await planSave(tx, {
    ...input,
    groupId: input.groupId ?? null,
    groupName: input.name?.trim() || group?.name || "this group",
  });
  const names = await recipeNames(tx, plan.changes.map((change) => change.recipeId));
  return plan.changes
    .map((change) => ({
      ...change,
      customerName: plan.found.find((c) => c.id === change.customerId)?.name ?? "",
      recipeName: names.get(change.recipeId) ?? "",
    }))
    .sort((a, b) => a.customerName.localeCompare(b.customerName) || a.recipeName.localeCompare(b.recipeName));
}

export async function createDiscountGroupCore(tx: Tx, input: CreateDiscountGroupInput, updatedById: string | null) {
  await lockAllGroups(tx);
  const save = { addIds: input.memberIds, removeIds: [], rules: input.rules };
  const plan = await planSave(tx, { ...save, groupId: null, groupName: input.name });
  assertSeen(plan, input.changes);
  const [group] = await refuseTakenName(
    tx
      .insert(distributorDiscountGroups)
      .values({ name: input.name, updatedById })
      .returning({ id: distributorDiscountGroups.id }),
  );
  await applySave(tx, group.id, save, plan);
  return group;
}

export async function updateDiscountGroupCore(tx: Tx, input: UpdateDiscountGroupInput, updatedById: string | null) {
  await lockAllGroups(tx);
  await lockGroup(tx, input.id);
  const plan = await planSave(tx, { ...input, groupId: input.id, groupName: input.name });
  assertSeen(plan, input.changes);
  await refuseTakenName(
    tx
      .update(distributorDiscountGroups)
      .set({ name: input.name, updatedById, updatedAt: new Date() })
      .where(eq(distributorDiscountGroups.id, input.id)),
  );
  await applySave(tx, input.id, input, plan);
  // Leaving keeps the distributor's own rules, so their discounts stay as they are.
  if (input.removeIds.length) {
    await tx.delete(distributorDiscountGroupMembers).where(and(
      eq(distributorDiscountGroupMembers.groupId, input.id),
      inArray(distributorDiscountGroupMembers.customerId, input.removeIds),
    ));
  }
  return { id: input.id };
}

export async function deleteDiscountGroupCore(tx: Tx, id: string) {
  await lockAllGroups(tx);
  await lockGroup(tx, id);
  // The foreign keys remove the group's rules and members. Members' own rules stay.
  await tx.delete(distributorDiscountGroups).where(eq(distributorDiscountGroups.id, id));
  return { success: true };
}
