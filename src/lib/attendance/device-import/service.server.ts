import { createHash } from "node:crypto";
import { createId } from "@paralleldrive/cuid2";
import { and, asc, desc, eq, gte, inArray, lte, ne, or } from "drizzle-orm";
import { db } from "@/db";
import {
  attendance,
  attendancePunches,
  employees,
  payrolls,
} from "@/db/schemas/hr-schema";
import {
  deviceAttendanceImports,
  deviceAttendancePersonMappings,
  deviceAttendancePunchClaims,
} from "@/db/schemas/device-attendance-schema";
import { lockEmployeePunchWrites } from "@/server-functions/hr/attendance/punch-write-lock";
import { recomputeAttendanceRow } from "../recompute-server";
import { invalidateDraftPayrollsForAttendance } from "../offline/payroll-invalidation.server";
import { parseDevicePunchReport } from "./parser.server";
import { planDeviceEmployeeRows, type DevicePlannedRow } from "./timeline";
import { isFieldStaff, planFieldStaffRows } from "./field-staff";
import { restoreFieldActivityAttendance } from "./field-staff.server";
import {
  assertAttendanceDatesEditable,
  lockAttendancePayrollWrites,
} from "./payroll.server";
import { nowPKTDate, toPKTDate, toPKTTime } from "../time";
import {
  findMissingWorkingDays,
  findPayrollCycleGaps,
  payrollCyclesForDates,
} from "./coverage";
import {
  DEVICE_IMPORT_MAX_BYTES,
  type DeviceImportPreview,
  type DeviceImportRowPreview,
  type DeviceImportUndoResult,
  type DevicePunchReportRow,
} from "./contracts";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Import = typeof deviceAttendanceImports.$inferSelect;
type Employee = typeof employees.$inferSelect;
export type DeviceImportSelection = {
  importId: string;
  mappings?: Record<string, string>;
};
const name = (employee: Employee) =>
  `${employee.firstName} ${employee.lastName}`.trim();
const importNote = (batch: Import) => `ZKBio Zlink import: ${batch.filename}`;
const fieldDutyHours = (employee: Employee) =>
  (employee.standardDutyHours || 8).toFixed(2);
const shiftDate = (date: string, days: number) =>
  new Date(new Date(`${date}T12:00:00Z`).getTime() + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

async function buildPlans(
  tx: Tx,
  batch: Import,
  selections: Record<string, string>,
  lock: boolean,
) {
  const [staff, links] = await Promise.all([
    tx.query.employees.findMany(),
    tx.query.deviceAttendancePersonMappings.findMany(),
  ]);
  const byId = new Map(staff.map((e) => [e.id, e]));
  const byCode = new Map(staff.map((e) => [e.employeeCode, e]));
  const linked = new Map(links.map((link) => [link.personId, link.employeeId]));
  const linkedPeople = new Map(
    links.map((link) => [link.employeeId, link.personId]),
  );
  const rowsByPerson = new Map<string, DevicePunchReportRow[]>();
  for (const row of batch.report.rows) {
    const group = rowsByPerson.get(row.personId) ?? [];
    group.push(row);
    rowsByPerson.set(row.personId, group);
  }
  const personIds = [...rowsByPerson.keys()];
  for (const [personId, employeeId] of Object.entries(selections)) {
    if (!rowsByPerson.has(personId) || !byId.has(employeeId))
      throw new Error("Employee mapping does not match this report.");
    if (linked.has(personId) && linked.get(personId) !== employeeId)
      throw new Error(
        `Device ID ${personId} is already linked to another employee.`,
      );
    if (
      linkedPeople.has(employeeId) &&
      linkedPeople.get(employeeId) !== personId
    )
      throw new Error("This employee already has another device Person ID.");
  }
  const resolved = new Map(
    personIds.map((id) => [
      id,
      byId.get(selections[id] ?? linked.get(id) ?? "") ?? byCode.get(id),
    ]),
  );
  const seenEmployees = new Set<string>();
  for (const [personId, employee] of resolved) {
    if (!employee) continue;
    if (
      linkedPeople.has(employee.id) &&
      linkedPeople.get(employee.id) !== personId
    )
      throw new Error("This employee already has another device Person ID.");
    if (seenEmployees.has(employee.id))
      throw new Error(
        "Two device Person IDs resolve to the same employee. Check employee mappings.",
      );
    seenEmployees.add(employee.id);
  }
  const employeeIds = [
    ...new Set([...resolved.values()].flatMap((e) => (e ? [e.id] : []))),
  ].sort();
  for (const id of employeeIds) {
    if (lock) await lockEmployeePunchWrites(tx, id);
  }
  const results = new Map<number, DeviceImportRowPreview>();
  const employeePlans: { employee: Employee; plans: DevicePlannedRow[] }[] = [];
  // Days to mark present, with the report row each came from.
  const fieldDays: { employee: Employee; rowNumbers: Map<string, number> }[] = [];
  const now = new Date();
  for (const personId of personIds) {
    const employee = resolved.get(personId);
    const rows = rowsByPerson.get(personId)!;
    if (!employee || employee.status === "pending_deletion") {
      for (const row of rows)
        results.set(row.rowNumber, {
          rowNumber: row.rowNumber,
          personId,
          personName: row.personName,
          employeeId: employee?.id ?? null,
          employeeName: employee ? name(employee) : null,
          date: row.date,
          punchTimes: row.punches,
          status: "needs_review",
          newPunchCount: 0,
          dutyHours: null,
          messages: [
            ...row.issues,
            employee
              ? "This employee is being deleted. HR must review this record."
              : "Link this device Person ID to an employee before importing.",
          ],
        });
      continue;
    }
    const dates = rows.flatMap((r) => (r.date ? [r.date] : [])).sort();
    if (!dates.length) {
      for (const row of rows)
        results.set(row.rowNumber, {
          rowNumber: row.rowNumber,
          personId,
          personName: row.personName,
          employeeId: employee.id,
          employeeName: name(employee),
          date: null,
          punchTimes: row.punches,
          status: "needs_review",
          messages: row.issues,
          newPunchCount: 0,
          dutyHours: null,
        });
      continue;
    }
    if (isFieldStaff(employee)) {
      const [records, lockedPayrolls] = await Promise.all([
        tx.query.attendance.findMany({
          columns: { date: true, status: true },
          where: and(
            eq(attendance.employeeId, employee.id),
            inArray(attendance.date, dates),
          ),
        }),
        tx.query.payrolls.findMany({
          columns: { startDate: true, endDate: true },
          where: and(
            lte(payrolls.startDate, dates.at(-1)!),
            gte(payrolls.endDate, dates[0]),
            inArray(payrolls.status, ["approved", "paid"]),
          ),
        }),
      ]);
      const plans = planFieldStaffRows({
        rows,
        attendanceRows: records,
        lockedDates: new Set(
          dates.filter((date) =>
            lockedPayrolls.some((p) => p.startDate <= date && p.endDate >= date),
          ),
        ),
        joiningDate: employee.joiningDate,
        now,
      });
      fieldDays.push({
        employee,
        rowNumbers: new Map(
          plans.flatMap((p) =>
            p.marksPresent ? [[p.row.date!, p.row.rowNumber] as const] : [],
          ),
        ),
      });
      for (const plan of plans)
        results.set(plan.row.rowNumber, {
          rowNumber: plan.row.rowNumber,
          personId,
          personName: plan.row.personName,
          employeeId: employee.id,
          employeeName: name(employee),
          date: plan.row.date,
          punchTimes: plan.row.punches,
          status: plan.status,
          messages: plan.messages,
          newPunchCount: 0,
          dutyHours: plan.marksPresent ? fieldDutyHours(employee) : null,
          ...(plan.marksPresent ? { marksPresent: true } : {}),
        });
      continue;
    }
    const first = shiftDate(dates[0], -1),
      last = shiftDate(dates.at(-1)!, 1);
    const claims = await tx.query.deviceAttendancePunchClaims.findMany({
      where: and(
        eq(deviceAttendancePunchClaims.employeeId, employee.id),
        gte(deviceAttendancePunchClaims.reportDate, first),
        lte(deviceAttendancePunchClaims.reportDate, last),
      ),
    });
    // HR can move a claimed punch outside the dates covered by its source report.
    const claimedDates = [
      ...new Set(claims.map((claim) => claim.attendanceDate)),
    ].sort();
    const earliest = claimedDates.length
      ? [first, claimedDates[0]].sort()[0]
      : first;
    const latest = claimedDates.length
      ? [last, claimedDates.at(-1)!].sort().at(-1)!
      : last;
    const [punches, records, lockedPayrolls] = await Promise.all([
      tx.query.attendancePunches.findMany({
        where: and(
          eq(attendancePunches.employeeId, employee.id),
          or(
            and(
              gte(
                attendancePunches.timestamp,
                new Date(`${first}T00:00:00+05:00`),
              ),
              lte(
                attendancePunches.timestamp,
                new Date(`${last}T23:59:59+05:00`),
              ),
            ),
            claimedDates.length
              ? inArray(attendancePunches.attendanceDate, claimedDates)
              : undefined,
          ),
        ),
        orderBy: [asc(attendancePunches.timestamp)],
      }),
      tx.query.attendance.findMany({
        where: and(
          eq(attendance.employeeId, employee.id),
          or(
            and(gte(attendance.date, first), lte(attendance.date, last)),
            claimedDates.length
              ? inArray(attendance.date, claimedDates)
              : undefined,
          ),
        ),
      }),
      tx.query.payrolls.findMany({
        where: and(
          lte(payrolls.startDate, latest),
          gte(payrolls.endDate, earliest),
          inArray(payrolls.status, ["approved", "paid"]),
        ),
      }),
    ]);
    const relevantDates = [
      ...new Set([
        ...dates,
        ...dates.map((d) => shiftDate(d, -1)),
        ...records.map((r) => r.date),
        ...claims.map((c) => c.attendanceDate),
      ]),
    ];
    const lockedDates = new Set(
      relevantDates.filter((date) =>
        lockedPayrolls.some((p) => p.startDate <= date && p.endDate >= date),
      ),
    );
    const safeRows = rows.map((row) =>
      row.date && row.date < employee.joiningDate
        ? {
            ...row,
            issues: [
              ...row.issues,
              "This date is before the employee's joining date.",
            ],
          }
        : row,
    );
    const plans = planDeviceEmployeeRows({
      rows: safeRows,
      existingPunches: punches,
      claims,
      attendanceRows: records,
      lockedDates,
      shifts: employee.shifts ?? [],
      now,
    });
    employeePlans.push({ employee, plans });
    for (const plan of plans)
      results.set(plan.row.rowNumber, {
        rowNumber: plan.row.rowNumber,
        personId,
        personName: plan.row.personName,
        employeeId: employee.id,
        employeeName: name(employee),
        date: plan.row.date,
        attendanceDates: plan.attendanceDates,
        punchTimes: plan.row.punches,
        punchDetails: plan.row.punches.map((time) => {
          const planned = plan.punches.find(
            (p) =>
              toPKTDate(p.timestamp) === plan.row.date &&
              toPKTTime(p.timestamp).slice(0, 5) === time,
          );
          return {
            time,
            direction: planned?.direction ?? null,
            attendanceDate: planned?.attendanceDate ?? null,
          };
        }),
        status: plan.status,
        messages: plan.messages,
        newPunchCount: plan.punches.filter((p) => !p.existingPunchId).length,
        dutyHours: plan.dutyHours,
      });
  }
  const reportDates = [
    ...new Set(batch.report.rows.flatMap((r) => (r.date ? [r.date] : []))),
  ].sort();
  if (reportDates.length) {
    const fromDate = reportDates[0];
    const toDate = reportDates.at(-1)!;
    // Field staff may never use the device, so only those this report or a saved
    // link ties to it are checked. Their trips and deliveries are saved days.
    const checkedStaff = staff.filter(
      (e) =>
        (e.status === "active" || e.status === "on_leave") &&
        (!isFieldStaff(e) ||
          employeeIds.includes(e.id) ||
          linkedPeople.has(e.id)) &&
        e.joiningDate <= toDate,
    );
    const staffIds = checkedStaff.map((e) => e.id);
    const lockedRanges = await tx.query.payrolls.findMany({
      columns: { startDate: true, endDate: true },
      where: and(
        lte(payrolls.startDate, toDate),
        gte(payrolls.endDate, fromDate),
        inArray(payrolls.status, ["approved", "paid"]),
      ),
    });
    const [savedDays, savedPunches] = staffIds.length
      ? await Promise.all([
          tx.query.attendance.findMany({
            columns: { employeeId: true, date: true },
            where: and(
              inArray(attendance.employeeId, staffIds),
              gte(attendance.date, fromDate),
              lte(attendance.date, toDate),
            ),
          }),
          tx.query.attendancePunches.findMany({
            columns: { employeeId: true, attendanceDate: true },
            where: and(
              inArray(attendancePunches.employeeId, staffIds),
              gte(attendancePunches.attendanceDate, fromDate),
              lte(attendancePunches.attendanceDate, toDate),
            ),
          }),
        ])
      : [[], []];
    const covered = new Map<string, Set<string>>();
    const cover = (employeeId: string, date: string | null) => {
      if (!date) return;
      const dates = covered.get(employeeId) ?? new Set<string>();
      dates.add(date);
      covered.set(employeeId, dates);
    };
    for (const day of savedDays) cover(day.employeeId, day.date);
    for (const punch of savedPunches)
      cover(punch.employeeId, punch.attendanceDate);
    for (const row of results.values()) {
      if (!row.employeeId) continue;
      cover(row.employeeId, row.date);
      for (const date of row.attendanceDates ?? []) cover(row.employeeId, date);
    }
    const missing = findMissingWorkingDays({
      employees: checkedStaff,
      fromDate,
      toDate,
      today: nowPKTDate(),
      covered,
    });
    let nextRowNumber =
      Math.max(0, ...batch.report.rows.map((r) => r.rowNumber)) + 1;
    const unlocked = missing.filter(
      ({ date }) =>
        !lockedRanges.some((p) => p.startDate <= date && p.endDate >= date),
    );
    for (const { employeeId, date } of unlocked.sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        a.employeeId.localeCompare(b.employeeId),
    )) {
      const employee = byId.get(employeeId)!;
      const rowNumber = nextRowNumber++;
      results.set(rowNumber, {
        rowNumber,
        personId:
          linkedPeople.get(employeeId) ??
          personIds.find((id) => resolved.get(id)?.id === employeeId) ??
          "",
        personName: "",
        employeeId,
        employeeName: name(employee),
        date,
        punchTimes: [],
        status: "needs_review",
        messages: [
          isFieldStaff(employee)
            ? "No punches or field work recorded on this working day. Mark it present if they worked, or absent, leave or another status."
            : "No punches on this working day. Mark the day absent, leave or another status.",
        ],
        newPunchCount: 0,
        dutyHours: null,
        missingDay: true,
      });
    }
  }
  const cycles = payrollCyclesForDates(reportDates);
  const recorded = cycles.length
    ? await tx.query.attendance.findMany({
        columns: { date: true },
        where: and(
          gte(attendance.date, cycles[0].cycleStart),
          lte(attendance.date, cycles.at(-1)!.cycleEnd),
        ),
      })
    : [];
  const cycleGaps = findPayrollCycleGaps({
    reportDates,
    recordedDates: recorded.map((r) => r.date),
    today: nowPKTDate(),
  });
  const sameFileUploads = await tx.query.deviceAttendanceImports.findMany({
    columns: { id: true, filename: true, createdAt: true, status: true },
    where: and(
      eq(deviceAttendanceImports.fileSha256, batch.fileSha256),
      ne(deviceAttendanceImports.id, batch.id),
    ),
    orderBy: [desc(deviceAttendanceImports.createdAt)],
  });
  // A completed import matters more than an abandoned preview. Uploads that were never
  // imported, or were undone, only matter to a later upload that is not imported itself.
  const duplicate =
    sameFileUploads.find((upload) => upload.status === "completed") ??
    (batch.status === "completed"
      ? undefined
      : sameFileUploads.find((upload) => upload.createdAt < batch.createdAt));
  return {
    employeePlans,
    fieldDays,
    resolved,
    links,
    preview: {
      importId: batch.id,
      filename: batch.filename,
      format: batch.report.format,
      status: batch.status,
      rows: [...results.values()].sort((a, b) => a.rowNumber - b.rowNumber),
      employees: staff
        .filter((e) => e.status !== "pending_deletion")
        .map((e) => ({
          id: e.id,
          employeeCode: e.employeeCode,
          name: name(e),
        })),
      cycleGaps,
      savedLinks: links
        .filter((link) => rowsByPerson.has(link.personId))
        .map(({ personId, employeeId }) => ({ personId, employeeId })),
      duplicateOf: duplicate && {
        importId: duplicate.id,
        filename: duplicate.filename,
        createdAt: duplicate.createdAt.toISOString(),
        status: duplicate.status,
      },
    } satisfies DeviceImportPreview,
  };
}

export async function uploadDeviceAttendance(
  file: File,
  actorId: string,
): Promise<DeviceImportPreview> {
  if (file.size === 0 || file.size > DEVICE_IMPORT_MAX_BYTES)
    throw new Error("Choose a CSV or Excel report up to 10 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const report = await parseDevicePunchReport(bytes);
  const [batch] = await db
    .insert(deviceAttendanceImports)
    .values({
      filename: file.name.slice(0, 500),
      fileSha256: createHash("sha256").update(bytes).digest("hex"),
      report,
      uploadedByUserId: actorId,
    })
    .returning();
  if (!batch) throw new Error("Unable to save this report. Please retry.");
  return previewDeviceAttendance({ importId: batch.id });
}

export async function previewDeviceAttendance(
  input: DeviceImportSelection,
): Promise<DeviceImportPreview> {
  return db.transaction(async (tx) => {
    const batch = await tx.query.deviceAttendanceImports.findFirst({
      where: eq(deviceAttendanceImports.id, input.importId),
    });
    if (!batch) throw new Error("Attendance upload not found.");
    return (await buildPlans(tx, batch, input.mappings ?? {}, false)).preview;
  });
}

export async function confirmDeviceAttendance(
  input: DeviceImportSelection,
  actorId: string,
): Promise<DeviceImportPreview> {
  return db.transaction(async (tx) => {
    await lockAttendancePayrollWrites(tx);
    const [batch] = await tx
      .select()
      .from(deviceAttendanceImports)
      .where(eq(deviceAttendanceImports.id, input.importId))
      .for("update");
    if (!batch) throw new Error("Attendance upload not found.");
    if (batch.status === "undone")
      throw new Error(
        "This import was undone. Upload the report again to import it.",
      );
    const { employeePlans, fieldDays, resolved, links, preview } = await buildPlans(
      tx,
      batch,
      input.mappings ?? {},
      true,
    );
    for (const [personId, employee] of resolved) {
      if (
        employee &&
        [...employeePlans, ...fieldDays].some(
          (plan) => plan.employee.id === employee.id,
        ) &&
        !links.some((link) => link.personId === personId)
      ) {
        await tx.insert(deviceAttendancePersonMappings).values({
          personId,
          employeeId: employee.id,
          linkedByUserId: actorId,
        });
      }
    }
    for (const { employee, plans } of employeePlans) {
      const proposed = plans.flatMap((plan) => plan.punches);
      const added = proposed
        .filter((p) => !p.existingPunchId)
        .map((p) => ({
          id: createId(),
          employeeId: employee.id,
          timestamp: p.timestamp,
          attendanceDate: p.attendanceDate,
          direction: p.direction,
          source: "device_import" as const,
          terminalUserId: actorId,
          note: importNote(batch),
        }));
      for (let offset = 0; offset < added.length; offset += 500)
        await tx
          .insert(attendancePunches)
          .values(added.slice(offset, offset + 500));
      const moved = proposed.filter((p) => p.movedFromDate);
      for (const p of moved) {
        await tx
          .update(attendancePunches)
          .set({ attendanceDate: p.attendanceDate })
          .where(eq(attendancePunches.id, p.existingPunchId!));
        await tx
          .update(deviceAttendancePunchClaims)
          .set({ attendanceDate: p.attendanceDate })
          .where(eq(deviceAttendancePunchClaims.punchId, p.existingPunchId!));
      }
      const ids = new Map(added.map((p) => [p.timestamp.getTime(), p.id]));
      const newClaims = proposed
        .filter((p) => !p.movedFromDate)
        .map((p) => ({
          importId: batch.id,
          employeeId: employee.id,
          timestamp: p.timestamp,
          reportDate: p.reportDate,
          attendanceDate: p.attendanceDate,
          direction: p.direction,
          punchId: p.existingPunchId ?? ids.get(p.timestamp.getTime())!,
        }));
      for (let offset = 0; offset < newClaims.length; offset += 500)
        await tx
          .insert(deviceAttendancePunchClaims)
          .values(newClaims.slice(offset, offset + 500));
      const affectedDates = [
        ...new Set([
          ...added.map((p) => p.attendanceDate),
          ...moved.flatMap((p) => [p.movedFromDate!, p.attendanceDate]),
        ]),
      ].sort();
      for (const date of affectedDates) {
        await recomputeAttendanceRow(tx, employee.id, date, {
          forceNightShift: [...added, ...moved].some(
            (p) => p.attendanceDate === date && toPKTDate(p.timestamp) !== date,
          ),
        });
        await invalidateDraftPayrollsForAttendance(tx, {
          deviceImportId: batch.id,
          employeeId: employee.id,
          attendanceDate: date,
        });
      }
    }
    // Row numbers whose day this import marked present, including by an earlier confirmation.
    const markedRows = new Set(
      batch.resultRows?.flatMap((row) =>
        row.marksPresent ? [row.rowNumber] : [],
      ),
    );
    for (const { employee, rowNumbers } of fieldDays) {
      for (const [date, rowNumber] of rowNumbers) {
        const [marked] = await tx
          .insert(attendance)
          .values({
            employeeId: employee.id,
            date,
            status: "present",
            dutyHours: fieldDutyHours(employee),
            entrySource: "biometric",
            notes: importNote(batch),
          })
          .onConflictDoNothing()
          .returning({ id: attendance.id });
        if (!marked) continue; // A trip saved the day first.
        markedRows.add(rowNumber);
        await invalidateDraftPayrollsForAttendance(tx, {
          deviceImportId: batch.id,
          employeeId: employee.id,
          attendanceDate: date,
        });
      }
    }
    const rows = preview.rows.map(({ marksPresent, ...row }) => ({
      ...row,
      ...(markedRows.has(row.rowNumber) ? { marksPresent: true } : {}),
      status:
        row.status === "ready" && (row.newPunchCount > 0 || marksPresent)
          ? ("imported" as const)
          : row.status,
    }));
    await tx
      .update(deviceAttendanceImports)
      .set({
        status: "completed",
        resultRows: rows,
        completedAt: new Date(),
        confirmedByUserId: actorId,
      })
      .where(eq(deviceAttendanceImports.id, batch.id));
    return { ...preview, status: "completed", rows };
  });
}

export async function undoDeviceAttendanceImport(
  importId: string,
  actorId: string,
): Promise<DeviceImportUndoResult> {
  return db.transaction(async (tx) => {
    await lockAttendancePayrollWrites(tx);
    const [batch] = await tx
      .select()
      .from(deviceAttendanceImports)
      .where(eq(deviceAttendanceImports.id, importId))
      .for("update");
    if (!batch) throw new Error("Attendance upload not found.");
    if (batch.status !== "completed")
      throw new Error("Only a completed import can be undone.");
    const claims = await tx.query.deviceAttendancePunchClaims.findMany({
      where: eq(deviceAttendancePunchClaims.importId, batch.id),
    });
    const markedDays = (batch.resultRows ?? []).flatMap((row) =>
      row.marksPresent && row.employeeId && row.date
        ? [{ employeeId: row.employeeId, date: row.date }]
        : [],
    );
    for (const id of [
      ...new Set([...claims, ...markedDays].map((c) => c.employeeId)),
    ].sort())
      await lockEmployeePunchWrites(tx, id);
    // Days HR edited since no longer look like the import left them, so they stay.
    const saved = markedDays.length
      ? await tx.query.attendance.findMany({
          where: and(
            inArray(
              attendance.employeeId,
              [...new Set(markedDays.map((day) => day.employeeId))],
            ),
            eq(attendance.status, "present"),
            eq(attendance.entrySource, "biometric"),
            eq(attendance.notes, importNote(batch)),
          ),
        })
      : [];
    const undoDays = saved.filter((row) =>
      markedDays.some(
        (day) => day.employeeId === row.employeeId && day.date === row.date,
      ),
    );
    const punchIds = claims.flatMap((c) => (c.punchId ? [c.punchId] : []));
    const punches = punchIds.length
      ? await tx.query.attendancePunches.findMany({
          where: inArray(attendancePunches.id, punchIds),
        })
      : [];
    // HR corrections are saved as manual punches and stay. So do punches this
    // import only matched, such as a QR punch at the same minute.
    const removable = punches.filter((p) => p.source === "device_import");
    const affected = new Map<string, Set<string>>();
    for (const { employeeId, attendanceDate } of [...claims, ...removable]) {
      const dates = affected.get(employeeId) ?? new Set<string>();
      dates.add(attendanceDate);
      affected.set(employeeId, dates);
    }
    await assertAttendanceDatesEditable(
      tx,
      [
        ...[...affected.values()].flatMap((dates) => [...dates]),
        ...undoDays.map((day) => day.date),
      ],
    );
    await tx
      .delete(deviceAttendancePunchClaims)
      .where(eq(deviceAttendancePunchClaims.importId, batch.id));
    if (removable.length)
      await tx.delete(attendancePunches).where(
        inArray(
          attendancePunches.id,
          removable.map((p) => p.id),
        ),
      );
    for (const [employeeId, dates] of affected) {
      for (const date of [...dates].sort()) {
        await recomputeAttendanceRow(tx, employeeId, date);
        await invalidateDraftPayrollsForAttendance(tx, {
          deviceImportId: batch.id,
          employeeId,
          attendanceDate: date,
        });
      }
    }
    for (const day of undoDays) {
      await tx.delete(attendance).where(eq(attendance.id, day.id));
      await restoreFieldActivityAttendance(tx, day.employeeId, day.date);
      await invalidateDraftPayrollsForAttendance(tx, {
        deviceImportId: batch.id,
        employeeId: day.employeeId,
        attendanceDate: day.date,
      });
    }
    await tx
      .update(deviceAttendanceImports)
      .set({ status: "undone", undoneAt: new Date(), undoneByUserId: actorId })
      .where(eq(deviceAttendanceImports.id, batch.id));
    return {
      removedPunchCount: removable.length,
      keptPunchCount: punches.length - removable.length,
      ...(undoDays.length ? { removedPresentDays: undoDays.length } : {}),
    };
  });
}

export async function discardDeviceAttendanceImport(importId: string) {
  await db.transaction(async (tx) => {
    await lockAttendancePayrollWrites(tx);
    const [batch] = await tx
      .select()
      .from(deviceAttendanceImports)
      .where(eq(deviceAttendanceImports.id, importId))
      .for("update");
    if (!batch) throw new Error("Attendance upload not found.");
    if (batch.status !== "preview")
      throw new Error(
        "Only an upload that was never imported can be discarded. Undo the import instead.",
      );
    await tx
      .delete(deviceAttendanceImports)
      .where(eq(deviceAttendanceImports.id, batch.id));
  });
}

// Existing punches keep their employee; this only changes future matching.
export async function unlinkDevicePerson(personId: string) {
  await db.transaction(async (tx) => {
    await lockAttendancePayrollWrites(tx);
    const [link] = await tx
      .delete(deviceAttendancePersonMappings)
      .where(eq(deviceAttendancePersonMappings.personId, personId))
      .returning();
    if (!link) throw new Error("This device Person ID is not linked.");
  });
}

export async function listDeviceAttendanceImports() {
  const batches = await db.query.deviceAttendanceImports.findMany({
    orderBy: [desc(deviceAttendanceImports.createdAt)],
    limit: 20,
  });
  return batches.map((batch) => ({
    id: batch.id,
    filename: batch.filename,
    createdAt: batch.createdAt.toISOString(),
    status: batch.status,
    totalRows: batch.report.rows.length,
    reviewRows:
      batch.resultRows?.filter(
        (r) => r.status === "needs_review" || r.status === "blocked",
      ).length ?? 0,
  }));
}
