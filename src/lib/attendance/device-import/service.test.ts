import { File as NodeFile } from "node:buffer";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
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
import { payrollAttendanceInvalidations } from "@/db/schemas/offline-attendance-schema";

const mock = vi.hoisted(() => ({
  db: {
    query: {} as Record<string, unknown>,
    transaction: vi.fn(),
    execute: vi.fn(),
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  recompute: vi.fn(),
}));
vi.mock("@/db", async () => ({
  db: mock.db,
  ...(await import("@/db/schemas/hr-schema")),
  ...(await import("@/db/schemas/offline-attendance-schema")),
}));
vi.mock("../recompute-server", () => ({
  recomputeAttendanceRow: mock.recompute,
}));
import {
  uploadDeviceAttendance,
  previewDeviceAttendance,
  confirmDeviceAttendance,
  undoDeviceAttendanceImport,
  discardDeviceAttendanceImport,
  unlinkDevicePerson,
} from "./service.server";

type Row = Record<string, unknown>;
let tables: Map<unknown, Row[]>;
const rows = (table: unknown) => tables.get(table)!;
function params(value: unknown): unknown[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(params);
  if ("value" in value && !Array.isArray(value.value)) return [value.value];
  if ("queryChunks" in value && Array.isArray(value.queryChunks))
    return value.queryChunks.flatMap(params);
  return [];
}
const file = (punches = "08:00, 13:00, 14:00, 17:00", personId = "112009") =>
  new NodeFile(
    [
      "Person ID,Person Name,Department,Date,Weekday,No. of Punch(s),Punch Records\r\n" +
        `${personId},Employee,Factory,2026-10-13,Tue,${punches.split(",").length},"${punches}"`,
    ],
    "total-punches.csv",
    { type: "text/csv" },
  ) as unknown as File;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-14T12:00:00+05:00"));
  vi.clearAllMocks();
  tables = new Map<unknown, Row[]>([
    [
      employees,
      [
        {
          id: "emp-1",
          employeeCode: "112009",
          firstName: "Employee",
          lastName: "One",
          joiningDate: "2026-01-01",
          shifts: [],
          status: "active",
          isDriver: false,
          isSalesman: false,
          isOrderBooker: false,
        },
      ],
    ],
    [attendance, []],
    [attendancePunches, []],
    [payrolls, []],
    [deviceAttendanceImports, []],
    [deviceAttendancePersonMappings, []],
    [deviceAttendancePunchClaims, []],
    [payrollAttendanceInvalidations, []],
  ]);
  const query: Record<string, unknown> = {};
  for (const [key, table] of Object.entries({
    employees,
    attendance,
    attendancePunches,
    payrolls,
    deviceAttendanceImports,
    deviceAttendancePersonMappings,
    deviceAttendancePunchClaims,
    payrollAttendanceInvalidations,
  })) {
    query[key] = {
      findMany: vi.fn(async (config: { where?: unknown } = {}) => {
        if (table === deviceAttendanceImports && config.where) {
          const [sha, excludedId] = params(config.where);
          return rows(table).filter(
            (row) => row.fileSha256 === sha && row.id !== excludedId,
          );
        }
        const statuses = params(config.where).filter((value) =>
          ["draft", "approved", "paid"].includes(String(value)),
        );
        return table === payrolls && statuses.length
          ? rows(table).filter((row) => statuses.includes(row.status))
          : [...rows(table)];
      }),
      findFirst: vi.fn(async (config: { where?: unknown } = {}) =>
        table === deviceAttendanceImports
          ? rows(table).find((row) => row.id === params(config.where)[0])
          : rows(table)[0],
      ),
    };
  }
  mock.db.query = query;
  mock.db.transaction.mockImplementation(async (callback) => callback(mock.db));
  mock.db.select.mockImplementation(() => ({
    from: (table: unknown) => ({
      where: (where: unknown) => ({
        for: async () =>
          rows(table).filter((row) => row.id === params(where)[0]),
      }),
    }),
  }));
  mock.db.insert.mockImplementation((table: unknown) => ({
    values: (value: Row | Row[]) => {
      const created = (Array.isArray(value) ? value : [value]).map(
        (row, i) => ({
          id: row.id ?? `${String(tables.size)}-${rows(table).length + i}`,
          status: "preview",
          createdAt: new Date(),
          ...row,
        }),
      );
      rows(table).push(...created);
      const returning = async () => created;
      return Object.assign(Promise.resolve(), {
        returning,
        onConflictDoNothing: () => ({ returning }),
      });
    },
  }));
  mock.db.update.mockImplementation((table: unknown) => ({
    set: (value: Row) => ({
      where: async () => {
        rows(table).forEach((row) => Object.assign(row, value));
      },
    }),
  }));
  mock.db.delete.mockImplementation((table: unknown) => ({
    where: (where: unknown) => {
      const keys = params(where);
      const removed = rows(table).filter((row) =>
        [row.id, row.importId, row.personId].some((key) => keys.includes(key)),
      );
      tables.set(
        table,
        rows(table).filter((row) => !removed.includes(row)),
      );
      return Object.assign(Promise.resolve(), {
        returning: async () => removed,
      });
    },
  }));
});
afterEach(() => vi.useRealTimers());

describe("device import service against live ledger state", () => {
  it("stages source rows and previews without writing attendance", async () => {
    const preview = await uploadDeviceAttendance(file(), "hr-1");
    expect(preview.rows[0]).toMatchObject({
      status: "ready",
      newPunchCount: 4,
      dutyHours: "8.00",
    });
    expect(rows(deviceAttendanceImports)[0]).toHaveProperty("fileSha256");
    expect(rows(attendancePunches)).toEqual([]);
  });
  it("confirms through the existing punch ledger, claims and recompute", async () => {
    const preview = await uploadDeviceAttendance(file(), "hr-1");
    const result = await confirmDeviceAttendance(
      { importId: preview.importId },
      "hr-1",
    );
    expect(result.rows[0].status).toBe("imported");
    expect(rows(attendancePunches)).toHaveLength(4);
    expect(rows(attendancePunches).map((p) => p.direction)).toEqual([
      "in",
      "out",
      "in",
      "out",
    ]);
    expect(rows(deviceAttendancePunchClaims)).toHaveLength(4);
    expect(mock.recompute).toHaveBeenCalledWith(
      mock.db,
      "emp-1",
      "2026-10-13",
      expect.any(Object),
    );
  });
  it("rechecks live data and imports no duplicates when confirmation is retried", async () => {
    const preview = await uploadDeviceAttendance(file(), "hr-1");
    await confirmDeviceAttendance({ importId: preview.importId }, "hr-1");
    const retry = await confirmDeviceAttendance(
      { importId: preview.importId },
      "hr-1",
    );
    expect(retry.rows[0].newPunchCount).toBe(0);
    expect(rows(attendancePunches)).toHaveLength(4);
    expect(rows(deviceAttendancePunchClaims)).toHaveLength(4);
  });
  it("preserves HR deletions on a later upload of the same raw timestamps", async () => {
    const preview = await uploadDeviceAttendance(file(), "hr-1");
    await confirmDeviceAttendance({ importId: preview.importId }, "hr-1");
    rows(attendancePunches).splice(0);
    rows(deviceAttendancePunchClaims).forEach((claim) => {
      claim.punchId = null;
    });
    const retry = await confirmDeviceAttendance(
      { importId: preview.importId },
      "hr-1",
    );
    expect(retry.rows[0].newPunchCount).toBe(0);
    expect(rows(attendancePunches)).toHaveLength(0);
  });
  it("keeps unmatched people for HR and persists an explicit mapping on confirmation", async () => {
    const preview = await uploadDeviceAttendance(
      file("08:00, 17:00", "device-42"),
      "hr-1",
    );
    expect(preview.rows[0]).toMatchObject({
      status: "needs_review",
      employeeId: null,
    });
    const input = {
      importId: preview.importId,
      mappings: { "device-42": "emp-1" },
    };
    expect((await previewDeviceAttendance(input)).rows[0].newPunchCount).toBe(
      2,
    );
    await confirmDeviceAttendance(input, "hr-1");
    expect(rows(deviceAttendancePersonMappings)[0]).toMatchObject({
      personId: "device-42",
      employeeId: "emp-1",
    });
  });
  it("does not overwrite HR's leave decision made after preview", async () => {
    const preview = await uploadDeviceAttendance(file(), "hr-1");
    rows(attendance).push({
      date: "2026-10-13",
      status: "leave",
      entrySource: "manual",
    });
    const result = await confirmDeviceAttendance(
      { importId: preview.importId },
      "hr-1",
    );
    expect(result.rows[0].status).toBe("blocked");
    expect(rows(attendancePunches)).toEqual([]);
  });
  it("retains automatic Person ID ownership across uploads", async () => {
    const first = await uploadDeviceAttendance(file(), "hr-1");
    await confirmDeviceAttendance({ importId: first.importId }, "hr-1");
    expect(rows(deviceAttendancePersonMappings)[0]).toMatchObject({
      personId: "112009",
      employeeId: "emp-1",
    });
    const another = await uploadDeviceAttendance(
      file("08:00, 17:00", "different-person"),
      "hr-1",
    );
    await expect(
      previewDeviceAttendance({
        importId: another.importId,
        mappings: { "different-person": "emp-1" },
      }),
    ).rejects.toThrow("already has another device Person ID");
  });
  it("refuses dates in payroll approved after preview", async () => {
    const preview = await uploadDeviceAttendance(file(), "hr-1");
    rows(payrolls).push({
      id: "payroll-1",
      status: "approved",
      startDate: "2026-10-01",
      endDate: "2026-10-31",
    });
    const result = await confirmDeviceAttendance(
      { importId: preview.importId },
      "hr-1",
    );
    expect(result.rows[0].status).toBe("blocked");
    expect(rows(attendancePunches)).toEqual([]);
  });
  it("invalidates draft payroll in the same write transaction", async () => {
    rows(payrolls).push({
      id: "payroll-1",
      status: "draft",
      startDate: "2026-10-01",
      endDate: "2026-10-31",
    });
    const preview = await uploadDeviceAttendance(file(), "hr-1");
    await confirmDeviceAttendance({ importId: preview.importId }, "hr-1");
    expect(rows(payrollAttendanceInvalidations)[0]).toMatchObject({
      payrollId: "payroll-1",
      deviceImportId: preview.importId,
    });
  });
  it("imports an incomplete day's evidence for manual correction without inventing checkout", async () => {
    const preview = await uploadDeviceAttendance(file("08:00"), "hr-1");
    const result = await confirmDeviceAttendance(
      { importId: preview.importId },
      "hr-1",
    );
    expect(result.rows[0].status).toBe("needs_review");
    expect(rows(attendancePunches)).toHaveLength(1);
    expect(rows(attendancePunches)[0].direction).toBe("in");
  });
});

describe("recovering from a wrong device report", () => {
  it("undoes an import by removing its punches and claims, keeping HR corrections", async () => {
    rows(payrolls).push({
      id: "payroll-1",
      status: "draft",
      startDate: "2026-10-01",
      endDate: "2026-10-31",
    });
    const preview = await uploadDeviceAttendance(file(), "hr-1");
    await confirmDeviceAttendance({ importId: preview.importId }, "hr-1");
    rows(attendancePunches)[0].source = "manual";
    mock.recompute.mockClear();
    const result = await undoDeviceAttendanceImport(preview.importId, "hr-2");
    expect(result).toEqual({ removedPunchCount: 3, keptPunchCount: 1 });
    expect(rows(attendancePunches)).toHaveLength(1);
    expect(rows(attendancePunches)[0].source).toBe("manual");
    expect(rows(deviceAttendancePunchClaims)).toEqual([]);
    expect(mock.recompute).toHaveBeenCalledWith(
      mock.db,
      "emp-1",
      "2026-10-13",
    );
    expect(rows(payrollAttendanceInvalidations)[0]).toMatchObject({
      payrollId: "payroll-1",
      deviceImportId: preview.importId,
    });
    expect(rows(deviceAttendanceImports)[0]).toMatchObject({
      status: "undone",
      undoneByUserId: "hr-2",
    });
    await expect(
      confirmDeviceAttendance({ importId: preview.importId }, "hr-1"),
    ).rejects.toThrow("This import was undone");
  });
  it("refuses to undo an import into approved payroll", async () => {
    const preview = await uploadDeviceAttendance(file(), "hr-1");
    await confirmDeviceAttendance({ importId: preview.importId }, "hr-1");
    rows(payrolls).push({
      id: "payroll-1",
      status: "approved",
      startDate: "2026-10-01",
      endDate: "2026-10-31",
    });
    await expect(
      undoDeviceAttendanceImport(preview.importId, "hr-1"),
    ).rejects.toThrow("approved or paid payroll");
    expect(rows(attendancePunches)).toHaveLength(4);
    expect(rows(deviceAttendancePunchClaims)).toHaveLength(4);
  });
  it("refuses to undo an upload that was never imported", async () => {
    const preview = await uploadDeviceAttendance(file(), "hr-1");
    await expect(
      undoDeviceAttendanceImport(preview.importId, "hr-1"),
    ).rejects.toThrow("Only a completed import can be undone.");
  });
  it("discards a preview but not a completed import", async () => {
    const preview = await uploadDeviceAttendance(file(), "hr-1");
    await discardDeviceAttendanceImport(preview.importId);
    expect(rows(deviceAttendanceImports)).toEqual([]);
    const imported = await uploadDeviceAttendance(file(), "hr-1");
    await confirmDeviceAttendance({ importId: imported.importId }, "hr-1");
    await expect(
      discardDeviceAttendanceImport(imported.importId),
    ).rejects.toThrow("Undo the import instead.");
  });
  it("unlinks a saved Person ID so it can be matched again", async () => {
    const first = await uploadDeviceAttendance(
      file("08:00, 17:00", "device-42"),
      "hr-1",
    );
    await confirmDeviceAttendance(
      { importId: first.importId, mappings: { "device-42": "emp-1" } },
      "hr-1",
    );
    expect(
      (await previewDeviceAttendance({ importId: first.importId })).savedLinks,
    ).toEqual([{ personId: "device-42", employeeId: "emp-1" }]);
    await unlinkDevicePerson("device-42");
    expect(rows(deviceAttendancePersonMappings)).toEqual([]);
    const after = await previewDeviceAttendance({ importId: first.importId });
    expect(after.rows[0].employeeId).toBeNull();
    await expect(unlinkDevicePerson("device-42")).rejects.toThrow(
      "not linked",
    );
  });
  it("flags a file that was already imported", async () => {
    const first = await uploadDeviceAttendance(file(), "hr-1");
    expect(first.duplicateOf).toBeUndefined();
    await confirmDeviceAttendance({ importId: first.importId }, "hr-1");
    const again = await uploadDeviceAttendance(file(), "hr-1");
    expect(again.duplicateOf).toMatchObject({
      filename: "total-punches.csv",
      status: "completed",
    });
    const different = await uploadDeviceAttendance(file("09:00, 18:00"), "hr-1");
    expect(different.duplicateOf).toBeUndefined();
  });
  it("points to an earlier preview only while this upload is not imported", async () => {
    const first = await uploadDeviceAttendance(file(), "hr-1");
    vi.setSystemTime(new Date("2026-10-14T12:05:00+05:00"));
    const again = await uploadDeviceAttendance(file(), "hr-1");
    expect(again.duplicateOf).toMatchObject({
      importId: first.importId,
      status: "preview",
    });
    const reopened = await previewDeviceAttendance({ importId: first.importId });
    expect(reopened.duplicateOf).toBeUndefined();
    Object.assign(
      rows(deviceAttendanceImports).find((row) => row.id === again.importId)!,
      { status: "completed" },
    );
    const imported = await previewDeviceAttendance({ importId: again.importId });
    expect(imported.duplicateOf).toBeUndefined();
  });
  describe("field staff days missing from the report", () => {
    const driverFile = (personId: string) =>
      new NodeFile(
        [
          "Person ID,Person Name,Department,Date,Weekday,No. of Punch(s),Punch Records\r\n" +
            ["2026-10-08", "2026-10-13"]
              .map((date) => `${personId},Someone,Factory,${date},Day,1,"07:30"`)
              .join("\r\n"),
        ],
        "total-punches.csv",
        { type: "text/csv" },
      ) as unknown as File;
    const missingDates = (
      preview: Awaited<ReturnType<typeof uploadDeviceAttendance>>,
    ) =>
      preview.rows
        .filter((row) => row.missingDay && row.employeeId === "emp-1")
        .map((row) => row.date);
    // 2026-10-09 is a Friday, the driver's rest day.
    beforeEach(() => {
      Object.assign(rows(employees)[0], { isDriver: true, restDays: [5] });
    });

    it("lists a matched driver's unrecorded working days for review", async () => {
      rows(attendance).push({
        employeeId: "emp-1",
        date: "2026-10-11",
        status: "present",
        entrySource: "driver_trip",
      });
      const preview = await uploadDeviceAttendance(driverFile("112009"), "hr-1");
      expect(missingDates(preview)).toEqual(["2026-10-10", "2026-10-12"]);
      expect(preview.rows.find((row) => row.missingDay)).toMatchObject({
        personId: "112009",
        status: "needs_review",
        newPunchCount: 0,
      });
    });

    it("imports only punched days and keeps the missing ones for review", async () => {
      const preview = await uploadDeviceAttendance(driverFile("112009"), "hr-1");
      const result = await confirmDeviceAttendance(
        { importId: preview.importId },
        "hr-1",
      );
      expect(rows(attendance).map((row) => row.date)).toEqual([
        "2026-10-08",
        "2026-10-13",
      ]);
      expect(missingDates(result)).toEqual([
        "2026-10-10",
        "2026-10-11",
        "2026-10-12",
      ]);
    });

    it("lists a linked driver who is absent from the whole report", async () => {
      rows(deviceAttendancePersonMappings).push({
        personId: "device-7",
        employeeId: "emp-1",
      });
      const preview = await uploadDeviceAttendance(driverFile("other"), "hr-1");
      expect(missingDates(preview)).toEqual([
        "2026-10-08",
        "2026-10-10",
        "2026-10-11",
        "2026-10-12",
        "2026-10-13",
      ]);
    });

    it("leaves out field staff who do not use the device", async () => {
      const preview = await uploadDeviceAttendance(driverFile("other"), "hr-1");
      expect(missingDates(preview)).toEqual([]);
    });
  });
});
