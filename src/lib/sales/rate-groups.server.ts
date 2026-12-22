import { and, asc, count, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { recipes } from "@/db/schemas/inventory-schema";
import { entityRecipeRates } from "@/db/schemas/sales-erp-schema";
import { customers, distributorRateGroups } from "@/db/schemas/sales-schema";
import type { Tx } from "@/lib/inventory/material-lots.server";
import type { EntityRecipeRateEntityType } from "@/lib/sales/entity-recipe-rate-config";
import {
  checkRateLines,
  type CreateRateGroupInput,
  groupRateChanges,
  type NamedRateChange,
  type RateChange,
  type RateGroup,
  type RateGroupPreviewInput,
  type RateLine,
  ratePrice,
  sameChanges,
  type UpdateRateGroupInput,
} from "@/lib/sales/rate-groups";

type RateOwner = { entityType: EntityRecipeRateEntityType; entityId: string };

// Lock order everywhere: the group first, then customers by id.

async function lockGroup(tx: Tx, id: string) {
  const [group] = await tx
    .select({ id: distributorRateGroups.id, name: distributorRateGroups.name })
    .from(distributorRateGroups)
    .where(eq(distributorRateGroups.id, id))
    .for("update");
  if (!group) throw new Error("Rate group not found.");
  return group;
}

const lockMembers = (tx: Tx, groupId: string) =>
  tx
    .select({ id: customers.id })
    .from(customers)
    .where(eq(customers.rateGroupId, groupId))
    .orderBy(asc(customers.id))
    .for("update");

const lockCustomers = (tx: Tx, ids: string[]) =>
  tx
    .select({
      id: customers.id,
      name: customers.name,
      customerType: customers.customerType,
      rateGroupId: customers.rateGroupId,
    })
    .from(customers)
    .where(inArray(customers.id, ids))
    .orderBy(asc(customers.id))
    .for("update");

async function groupName(tx: Tx, id: string) {
  const [group] = await tx
    .select({ name: distributorRateGroups.name })
    .from(distributorRateGroups)
    .where(eq(distributorRateGroups.id, id));
  return group?.name ?? "";
}

/**
 * Everyone whose rows must change together with this owner's rate for one recipe, locked.
 * A group member keeps their own price for recipes the group has no price for.
 */
async function lockRateOwners(tx: Tx, owner: RateOwner, recipeId: string): Promise<RateOwner[]> {
  if (owner.entityType === "distributor_group") {
    await lockGroup(tx, owner.entityId);
    const members = await lockMembers(tx, owner.entityId);
    return [owner, ...members.map((m) => ({ entityType: "distributor" as const, entityId: m.id }))];
  }
  if (owner.entityType === "distributor") {
    const [customer] = await lockCustomers(tx, [owner.entityId]);
    if (customer?.rateGroupId) {
      const [shared] = await tx
        .select({ id: entityRecipeRates.id })
        .from(entityRecipeRates)
        .where(and(
          eq(entityRecipeRates.entityType, "distributor_group"),
          eq(entityRecipeRates.entityId, customer.rateGroupId),
          eq(entityRecipeRates.recipeId, recipeId),
        ));
      if (shared) {
        throw new Error(
          `${customer.name}'s rate for this recipe is shared with the group ${await groupName(tx, customer.rateGroupId)}. Change the group's rate instead.`,
        );
      }
    }
  }
  return [owner];
}

async function upsertRates(
  tx: Tx,
  rows: (RateOwner & { recipeId: string; pricePerCarton: string })[],
  updatedById: string | null,
) {
  if (!rows.length) return;
  await tx
    .insert(entityRecipeRates)
    .values(rows.map((row) => ({ ...row, updatedById })))
    .onConflictDoUpdate({
      target: [entityRecipeRates.entityType, entityRecipeRates.entityId, entityRecipeRates.recipeId],
      set: { pricePerCarton: sql`excluded.price_per_carton`, updatedById, updatedAt: new Date() },
    });
}

export async function saveRateCore(
  tx: Tx,
  input: RateOwner & { recipeId: string; pricePerCarton: number },
  updatedById: string | null,
) {
  const { entityType, entityId, recipeId } = input;
  const owners = await lockRateOwners(tx, { entityType, entityId }, recipeId);
  const pricePerCarton = ratePrice(input.pricePerCarton);
  await upsertRates(tx, owners.map((owner) => ({ ...owner, recipeId, pricePerCarton })), updatedById);
  return { success: true };
}

export async function removeRateCore(tx: Tx, rateId: string) {
  const [rate] = await tx.select().from(entityRecipeRates).where(eq(entityRecipeRates.id, rateId));
  if (!rate) return;
  const owners = await lockRateOwners(tx, {
    entityType: rate.entityType as EntityRecipeRateEntityType,
    entityId: rate.entityId,
  }, rate.recipeId);
  await tx.delete(entityRecipeRates).where(
    and(
      eq(entityRecipeRates.recipeId, rate.recipeId),
      or(
        ...owners.map((owner) =>
          and(eq(entityRecipeRates.entityType, owner.entityType), eq(entityRecipeRates.entityId, owner.entityId)),
        ),
      ),
    ),
  );
}

export async function listRateGroupsCore(tx: Tx): Promise<RateGroup[]> {
  const groups = await tx
    .select({ id: distributorRateGroups.id, name: distributorRateGroups.name })
    .from(distributorRateGroups)
    .orderBy(asc(distributorRateGroups.name));
  const members = await tx
    .select({ id: customers.id, name: customers.name, groupId: customers.rateGroupId })
    .from(customers)
    .where(isNotNull(customers.rateGroupId))
    .orderBy(asc(customers.name));
  const counts = await tx
    .select({ groupId: entityRecipeRates.entityId, value: count() })
    .from(entityRecipeRates)
    .where(eq(entityRecipeRates.entityType, "distributor_group"))
    .groupBy(entityRecipeRates.entityId);
  return groups.map((group) => ({
    ...group,
    members: members.filter((m) => m.groupId === group.id).map(({ id, name }) => ({ id, name })),
    rateCount: counts.find((c) => c.groupId === group.id)?.value ?? 0,
  }));
}

const ratesOf = (tx: Tx, entityType: EntityRecipeRateEntityType, entityIds: string[]) =>
  tx
    .select({
      entityId: entityRecipeRates.entityId,
      recipeId: entityRecipeRates.recipeId,
      pricePerCarton: entityRecipeRates.pricePerCarton,
    })
    .from(entityRecipeRates)
    .where(and(eq(entityRecipeRates.entityType, entityType), inArray(entityRecipeRates.entityId, entityIds)));

/** Refuses anyone who can't join. `groupId` is the group being joined, or null for a new one. */
async function assertCanJoin(
  tx: Tx,
  found: Awaited<ReturnType<typeof lockCustomers>>,
  ids: string[],
  groupId: string | null,
) {
  const joiners = found.filter((customer) => ids.includes(customer.id));
  if (joiners.length !== new Set(ids).size || joiners.some((c) => c.customerType !== "distributor")) {
    throw new Error("Only distributors can join a rate group.");
  }
  for (const customer of joiners) {
    if (customer.rateGroupId && customer.rateGroupId !== groupId) {
      throw new Error(`${customer.name} is already in the group ${await groupName(tx, customer.rateGroupId)}.`);
    }
  }
}

/**
 * Member price changes for a group's new price list. `stayingIds` were already members: a recipe
 * taken off the group also loses its price for them. Joiners only get the group's recipes.
 */
async function groupChanges(tx: Tx, input: { target: RateLine[]; previous: RateLine[]; stayingIds: string[]; addIds: string[] }) {
  const ids = [...new Set([...input.stayingIds, ...input.addIds])];
  if (!ids.length) return [];
  const current = await ratesOf(tx, "distributor", ids);
  const removed = input.previous.map((line) => line.recipeId);
  return ids.flatMap((id) =>
    groupRateChanges({
      customerId: id,
      current: current.filter((line) => line.entityId === id),
      target: input.target,
      removed: input.stayingIds.includes(id) ? removed : [],
    }),
  );
}

const cleanRates = (rates: RateLine[]) => {
  checkRateLines(rates);
  return rates.map((line) => ({ recipeId: line.recipeId, pricePerCarton: ratePrice(line.pricePerCarton) }));
};

function assertSeen(actual: RateChange[], seen: RateChange[]) {
  if (!sameChanges(actual, seen)) {
    throw new Error("Prices changed since you checked. Look at the list again.");
  }
}

async function applyChanges(tx: Tx, changes: RateChange[], updatedById: string | null) {
  await upsertRates(
    tx,
    changes.flatMap((change) =>
      change.to === null
        ? []
        : [{ entityType: "distributor" as const, entityId: change.customerId, recipeId: change.recipeId, pricePerCarton: change.to }],
    ),
    updatedById,
  );
  const removed = changes.filter((change) => change.to === null);
  if (removed.length) {
    await tx.delete(entityRecipeRates).where(
      and(
        eq(entityRecipeRates.entityType, "distributor"),
        or(
          ...removed.map((change) =>
            and(eq(entityRecipeRates.entityId, change.customerId), eq(entityRecipeRates.recipeId, change.recipeId)),
          ),
        ),
      ),
    );
  }
}

async function refuseTakenName<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    const constraint = (error as { cause?: { constraint?: string } }).cause?.constraint;
    if (constraint === "distributor_rate_groups_name_unique") {
      throw new Error("A group with this name already exists.");
    }
    throw error;
  }
}

/** Group rows: the new list, with recipes taken off the list deleted. */
async function saveGroupRates(tx: Tx, groupId: string, previous: RateLine[], target: RateLine[], updatedById: string | null) {
  const dropped = previous.filter((line) => !target.some((row) => row.recipeId === line.recipeId)).map((line) => line.recipeId);
  if (dropped.length) {
    await tx.delete(entityRecipeRates).where(and(
      eq(entityRecipeRates.entityType, "distributor_group"),
      eq(entityRecipeRates.entityId, groupId),
      inArray(entityRecipeRates.recipeId, dropped),
    ));
  }
  await upsertRates(tx, target.map((line) => ({ entityType: "distributor_group" as const, entityId: groupId, ...line })), updatedById);
}

/** Members after the save, and the group's list before it. A new group has neither. */
async function groupState(tx: Tx, groupId: string | undefined, removeIds: string[]) {
  if (!groupId) return { stayingIds: [] as string[], previous: [] as RateLine[] };
  const members = await lockMembers(tx, groupId);
  const previous = await ratesOf(tx, "distributor_group", [groupId]);
  return { stayingIds: members.map((m) => m.id).filter((id) => !removeIds.includes(id)), previous };
}

/** Prices that would change for a new group (no `groupId`) or an existing one. */
export async function previewRateGroupCore(tx: Tx, input: RateGroupPreviewInput): Promise<NamedRateChange[]> {
  if (input.groupId) await lockGroup(tx, input.groupId);
  const target = cleanRates(input.rates);
  const { stayingIds, previous } = await groupState(tx, input.groupId, input.removeIds);
  const found = await lockCustomers(tx, [...new Set([...input.addIds, ...stayingIds])]);
  await assertCanJoin(tx, found, input.addIds, input.groupId ?? null);
  const changes = await groupChanges(tx, { target, previous, stayingIds, addIds: input.addIds });
  if (!changes.length) return [];
  const names = await tx
    .select({ id: recipes.id, name: recipes.name })
    .from(recipes)
    .where(inArray(recipes.id, changes.map((change) => change.recipeId)));
  return changes
    .map((change) => ({
      ...change,
      customerName: found.find((c) => c.id === change.customerId)?.name ?? "",
      recipeName: names.find((r) => r.id === change.recipeId)?.name ?? "",
    }))
    .sort((a, b) => a.customerName.localeCompare(b.customerName) || a.recipeName.localeCompare(b.recipeName));
}

export async function createRateGroupCore(
  tx: Tx,
  input: CreateRateGroupInput,
  updatedById: string | null,
) {
  const target = cleanRates(input.rates);
  const found = await lockCustomers(tx, input.memberIds);
  await assertCanJoin(tx, found, input.memberIds, null);
  const changes = await groupChanges(tx, { target, previous: [], stayingIds: [], addIds: input.memberIds });
  assertSeen(changes, input.changes);

  const [group] = await refuseTakenName(
    tx
      .insert(distributorRateGroups)
      .values({ name: input.name, updatedById })
      .returning({ id: distributorRateGroups.id }),
  );
  await saveGroupRates(tx, group.id, [], target, updatedById);
  await applyChanges(tx, changes, updatedById);
  await tx.update(customers).set({ rateGroupId: group.id }).where(inArray(customers.id, input.memberIds));
  return group;
}

export async function updateRateGroupCore(
  tx: Tx,
  input: UpdateRateGroupInput,
  updatedById: string | null,
) {
  await lockGroup(tx, input.id);
  const target = cleanRates(input.rates);
  const { stayingIds, previous } = await groupState(tx, input.id, input.removeIds);
  const found = await lockCustomers(tx, [...new Set([...input.addIds, ...input.removeIds, ...stayingIds])]);
  await assertCanJoin(tx, found, input.addIds, input.id);
  const changes = await groupChanges(tx, { target, previous, stayingIds, addIds: input.addIds });
  assertSeen(changes, input.changes);

  await refuseTakenName(
    tx
      .update(distributorRateGroups)
      .set({ name: input.name, updatedById, updatedAt: new Date() })
      .where(eq(distributorRateGroups.id, input.id)),
  );
  await saveGroupRates(tx, input.id, previous, target, updatedById);
  await applyChanges(tx, changes, updatedById);
  await tx.update(customers).set({ rateGroupId: input.id }).where(inArray(customers.id, input.addIds));
  // Leaving keeps the distributor's own rows, so their prices stay as they are.
  await tx
    .update(customers)
    .set({ rateGroupId: null })
    .where(and(inArray(customers.id, input.removeIds), eq(customers.rateGroupId, input.id)));
  return { id: input.id };
}

export async function deleteRateGroupCore(tx: Tx, id: string) {
  await lockGroup(tx, id);
  await lockMembers(tx, id);
  await tx
    .delete(entityRecipeRates)
    .where(and(eq(entityRecipeRates.entityType, "distributor_group"), eq(entityRecipeRates.entityId, id)));
  // The foreign key clears the members' rate_group_id. Their own rate rows stay.
  await tx.delete(distributorRateGroups).where(eq(distributorRateGroups.id, id));
  return { success: true };
}
