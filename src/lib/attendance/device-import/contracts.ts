import type { DeviceImportCycleGap } from "./coverage";

export const DEVICE_IMPORT_MAX_BYTES = 10 * 1024 * 1024;
export const DEVICE_IMPORT_MAX_ROWS = 20_000;

export type DevicePunchReportRow = {
  rowNumber: number;
  personId: string;
  personName: string;
  department: string;
  date: string | null;
  punches: string[];
  reportedCount: number | null;
  issues: string[];
};

export type DevicePunchReport = {
  format: "csv" | "xlsx";
  rows: DevicePunchReportRow[];
};

export type DeviceImportMappings = Record<string, string>;
export type DeviceImportRowStatus =
  | "ready"
  | "unchanged"
  | "needs_review"
  | "blocked"
  | "imported";

export type DeviceImportRowPreview = {
  rowNumber: number;
  personId: string;
  personName: string;
  employeeId: string | null;
  employeeName: string | null;
  date: string | null;
  attendanceDates?: string[];
  punchTimes: string[];
  /** Per-punch direction and owning attendance date, in report order. */
  punchDetails?: {
    time: string;
    direction: "in" | "out" | null;
    attendanceDate: string | null;
  }[];
  status: DeviceImportRowStatus;
  messages: string[];
  newPunchCount: number;
  dutyHours: string | null;
  /** Field staff: importing this row marks the day present, or an earlier import of it did. */
  marksPresent?: boolean;
  /** A working day with no report row and no saved attendance for this employee. */
  missingDay?: boolean;
};

export type DeviceImportStatus = "preview" | "completed" | "undone";

export type DeviceImportPreview = {
  importId: string;
  filename: string;
  format: "csv" | "xlsx";
  status: DeviceImportStatus;
  rows: DeviceImportRowPreview[];
  employees: { id: string; employeeCode: string; name: string }[];
  /** Payroll months (16th to 15th) the report only partly covers. */
  cycleGaps?: DeviceImportCycleGap[];
  /** Saved device Person ID links for people in this report. */
  savedLinks?: { personId: string; employeeId: string }[];
  /** The most relevant earlier upload of the same file bytes. */
  duplicateOf?: {
    importId: string;
    filename: string;
    createdAt: string;
    status: DeviceImportStatus;
  };
};

export type DeviceImportUndoResult = {
  removedPunchCount: number;
  keptPunchCount: number;
  removedPresentDays?: number;
};
