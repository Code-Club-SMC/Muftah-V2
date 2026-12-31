import type { NavigationItem } from "./constants";

export const SYSTEM_ROLE_SLUGS = [
  "super-admin",
  "admin",
  "finance-manager",
  "operator",
  "order-booker",
  "attendance-terminal",
] as const;

export type SystemRoleSlug = (typeof SYSTEM_ROLE_SLUGS)[number];

export const MODULE_KEYS = [
  "dashboard",
  "manufacturing",
  "inventory",
  "suppliers",
  "sales",
  "order-booker",
  "finance",
  "hr",
  "operator",
  "user-management",
  "rbac",
  "reports",
] as const;

export type ModuleKey = (typeof MODULE_KEYS)[number];

export const PERMISSION_KEYS = [
  "dashboard.view",
  "dashboard.activity-timeline",
  "dashboard.activity-timeline.manage",
  "manufacturing.view",
  "manufacturing.manage",
  "manufacturing.run.read",
  "manufacturing.run.manage",
  "manufacturing.qc.read",
  "manufacturing.qc.manage",
  "manufacturing.carton.topup",
  "manufacturing.carton.remove",
  "manufacturing.carton.override",
  "manufacturing.carton.bulk",
  "manufacturing.carton.merge",
  "manufacturing.carton.repack",
  "manufacturing.carton.retire",
  "manufacturing.batch.close",
  "manufacturing.batch.reopen",
  "manufacturing.carton.add",
  "manufacturing.carton.transfer",
  "manufacturing.dispatch",
  "manufacturing.returns",
  "manufacturing.qc.hold",
  "manufacturing.qc.release",
  "manufacturing.stock-count",
  "manufacturing.stock-count.approve",
  "manufacturing.integrity.check",
  "manufacturing.integrity.alerts",
  "manufacturing.audit.export",
  "inventory.view",
  "inventory.manage",
  "inventory.lab-reports.view",
  "inventory.lab-reports.manage",
  "inventory.stock-reconciliation.manage",
  "inventory.returns.receive",
  "inventory.returns.dispose",
  "suppliers.view",
  "suppliers.manage",
  "sales.view",
  "sales.manage",
  "sales.returns.override-price",
  "sales.returns.create",
  "sales.returns.approve",
  "sales.people.view",
  "sales.people.manage",
  "sales.config.view",
  "sales.config.manage",
      "sales.overview",
      "sales.orders.view",
      "sales.orders.manage",
      "sales.recovery.view",
  "sales.recovery.manage",
  "sales.ledger-adjustments.manage",
  "sales.offline.view",
  "sales.offline.workbooks.manage",
  "sales.offline.upload",
  "sales.offline.review",
  "sales.offline.post",
  "finance.view",
  "finance.manage",
  "finance.payments.verify",
  "finance.payments.reverse",
  "finance.refunds.issue",
  "finance.expenses.approve",
  "hr.view",
  "hr.manage",
  "attendance.offline.view",
  "attendance.offline.workbooks.manage",
  "attendance.offline.upload",
  "attendance.offline.outage.confirm",
  "attendance.offline.import.review",
  "attendance.offline.audit.view",
  "attendance_terminal.scan",
  "operator.view",
  "operator.run.read",
  "operator.run.log",
  "operator.run.complete",
  "operator.run.fail",
  "user-management.view",
  "user-management.users.manage",
  "user-management.roles.manage",
  "reports.view",
  "reports.loss.view",
  "reports.loss.limits.manage",
  "order-booker.view",
  "order-booker.orders.manage",
  "order-booker.trips.manage",
  "order-booker.recoveries.manage",
] as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[number];

export type PermissionDefinition = {
  key: PermissionKey;
  moduleKey: ModuleKey;
  label: string;
  description: string;
  kind: "route" | "action";
  routePattern?: string;
};

export const PERMISSION_DEFINITIONS: PermissionDefinition[] = [
  {
    key: "dashboard.view",
    moduleKey: "dashboard",
    label: "View dashboard",
    description: "Open the operational dashboard.",
    kind: "route",
    routePattern: "/dashboard",
  },
  {
    key: "dashboard.activity-timeline",
    moduleKey: "dashboard",
    label: "View activity timeline",
    description: "Access the system-wide activity timeline for auditing all mutations.",
    kind: "route",
    routePattern: "/dashboard/activity-timeline",
  },
  {
    key: "dashboard.activity-timeline.manage",
    moduleKey: "dashboard",
    label: "Manage activity timeline",
    description: "Log manual events to the system-wide activity timeline.",
    kind: "action",
  },
  {
    key: "manufacturing.view",
    moduleKey: "manufacturing",
    label: "View manufacturing",
    description: "Open manufacturing overview routes.",
    kind: "route",
    routePattern: "/manufacturing",
  },
  {
    key: "manufacturing.manage",
    moduleKey: "manufacturing",
    label: "Manage manufacturing",
    description: "Create and update manufacturing records.",
    kind: "action",
  },
  {
    key: "manufacturing.run.read",
    moduleKey: "manufacturing",
    label: "View production run detail",
    description: "Open the manufacturing production run detail route.",
    kind: "route",
    routePattern: "/manufacturing/mixing/$runId",
  },
  {
    key: "manufacturing.run.manage",
    moduleKey: "manufacturing",
    label: "Manage production runs",
    description: "Start, cancel, and administer production runs.",
    kind: "action",
  },
  {
    key: "manufacturing.qc.read",
    moduleKey: "manufacturing",
    label: "View production QC reports",
    description: "Select mixing batches and read their quality control reports.",
    kind: "route",
    routePattern: "/manufacturing/qc",
  },
  {
    key: "manufacturing.qc.manage",
    moduleKey: "manufacturing",
    label: "Manage production QC reports",
    description: "Create, edit and delete mixing batch quality control reports.",
    kind: "action",
  },
  {
    key: "manufacturing.carton.topup",
    moduleKey: "manufacturing",
    label: "Top-up cartons",
    description: "Add packs to partial cartons.",
    kind: "action",
  },
  {
    key: "manufacturing.carton.remove",
    moduleKey: "manufacturing",
    label: "Remove packs from cartons",
    description: "Remove packs from cartons.",
    kind: "action",
  },
  {
    key: "manufacturing.carton.override",
    moduleKey: "manufacturing",
    label: "Override carton pack count",
    description: "Set a carton to an exact pack count (supervisor+).",
    kind: "action",
  },
  {
    key: "manufacturing.carton.bulk",
    moduleKey: "manufacturing",
    label: "Bulk adjust cartons",
    description: "Apply bulk adjustments to multiple cartons at once.",
    kind: "action",
  },
  {
    key: "manufacturing.carton.merge",
    moduleKey: "manufacturing",
    label: "Merge cartons",
    description: "Merge packs from multiple partial cartons into one.",
    kind: "action",
  },
  {
    key: "manufacturing.carton.repack",
    moduleKey: "manufacturing",
    label: "Repack cartons",
    description: "Change a carton's capacity (manager+).",
    kind: "action",
  },
  {
    key: "manufacturing.carton.retire",
    moduleKey: "manufacturing",
    label: "Retire cartons",
    description: "Retire damaged or lost cartons from inventory.",
    kind: "action",
  },
  {
    key: "manufacturing.batch.close",
    moduleKey: "manufacturing",
    label: "Close production batches",
    description: "Seal all cartons and close a production run.",
    kind: "action",
  },
  {
    key: "manufacturing.batch.reopen",
    moduleKey: "manufacturing",
    label: "Reopen production batches",
    description: "Reopen a closed production run for corrections (admin only).",
    kind: "action",
  },
  {
    key: "manufacturing.carton.add",
    moduleKey: "manufacturing",
    label: "Add cartons to batch",
    description: "Add supplementary cartons to a production run.",
    kind: "action",
  },
  {
    key: "manufacturing.carton.transfer",
    moduleKey: "manufacturing",
    label: "Transfer packs between cartons",
    description: "Move packs from one carton to another.",
    kind: "action",
  },
  {
    key: "manufacturing.dispatch",
    moduleKey: "manufacturing",
    label: "Dispatch cartons",
    description: "Dispatch cartons for delivery.",
    kind: "action",
  },
  {
    key: "manufacturing.returns",
    moduleKey: "manufacturing",
    label: "Process returns",
    description: "Process returned dispatched packs (good or damaged).",
    kind: "action",
  },
  {
    key: "manufacturing.qc.hold",
    moduleKey: "manufacturing",
    label: "Apply QC hold",
    description: "Place a carton on QC hold.",
    kind: "action",
  },
  {
    key: "manufacturing.qc.release",
    moduleKey: "manufacturing",
    label: "Release QC hold",
    description: "Clear or condemn a carton on QC hold (manager+).",
    kind: "action",
  },
  {
    key: "manufacturing.stock-count",
    moduleKey: "manufacturing",
    label: "Conduct stock count",
    description: "Create and enter physical stock count sessions.",
    kind: "action",
  },
  {
    key: "manufacturing.stock-count.approve",
    moduleKey: "manufacturing",
    label: "Approve stock counts",
    description: "Approve or reject flagged stock count lines (manager+).",
    kind: "action",
  },
  {
    key: "manufacturing.integrity.check",
    moduleKey: "manufacturing",
    label: "Run integrity checks",
    description: "Run on-demand integrity checks (admin only).",
    kind: "action",
  },
  {
    key: "manufacturing.integrity.alerts",
    moduleKey: "manufacturing",
    label: "View integrity alerts",
    description: "View and manage integrity alert status.",
    kind: "route",
    routePattern: "/manufacturing/integrity",
  },
  {
    key: "manufacturing.audit.export",
    moduleKey: "manufacturing",
    label: "Export audit logs",
    description: "Export carton audit logs as CSV (supervisor+).",
    kind: "action",
  },
  {
    key: "inventory.view",
    moduleKey: "inventory",
    label: "View inventory",
    description: "Open inventory and factory floor routes.",
    kind: "route",
    routePattern: "/inventory",
  },
  {
    key: "inventory.manage",
    moduleKey: "inventory",
    label: "Manage inventory",
    description: "Create and update inventory resources.",
    kind: "action",
  },
  {
    key: "inventory.lab-reports.view",
    moduleKey: "inventory",
    label: "View chemical lab reports",
    description:
      "Open the chemical lab reports page only, without stock, prices or the rest of inventory.",
    kind: "route",
    routePattern: "/inventory/lab-reports",
  },
  {
    key: "inventory.lab-reports.manage",
    moduleKey: "inventory",
    label: "Manage chemical lab reports",
    description: "Create, edit and delete lab reports for purchased chemicals.",
    kind: "action",
  },
  {
    key: "inventory.stock-reconciliation.manage",
    moduleKey: "inventory",
    label: "Resolve offline stock differences",
    description: "Review and resolve stock deficits created by offline sales.",
    kind: "action",
  },
  {
    key: "suppliers.view",
    moduleKey: "suppliers",
    label: "View suppliers",
    description: "Open supplier management routes.",
    kind: "route",
    routePattern: "/suppliers",
  },
  {
    key: "suppliers.manage",
    moduleKey: "suppliers",
    label: "Manage suppliers",
    description: "Create, update, and delete supplier records.",
    kind: "action",
  },
  {
    key: "sales.view",
    moduleKey: "sales",
    label: "View sales",
    description: "Open customer and invoice routes.",
    kind: "route",
    routePattern: "/sales",
  },
  {
    key: "sales.manage",
    moduleKey: "sales",
    label: "Manage sales",
    description: "Create invoices and maintain customer data.",
    kind: "action",
  },
  {
    key: "sales.returns.override-price",
    moduleKey: "sales",
    label: "Override return refund price",
    description: "Refund a sales return above the price charged on the invoice, with a reason.",
    kind: "action",
  },
  {
    key: "sales.returns.create",
    moduleKey: "sales",
    label: "Request sales returns",
    description: "Record a customer's request to send goods back against an invoice.",
    kind: "action",
  },
  {
    key: "sales.returns.approve",
    moduleKey: "sales",
    label: "Approve sales returns",
    description: "Approve, reject, cancel and void sales returns.",
    kind: "action",
  },
  {
    key: "inventory.returns.receive",
    moduleKey: "inventory",
    label: "Receive returned goods",
    description: "Count and inspect returned goods and complete the return.",
    kind: "action",
  },
  {
    key: "inventory.returns.dispose",
    moduleKey: "inventory",
    label: "Dispose returned stock",
    description: "Scrap damaged or expired returned packs, sell them as seconds, lower their value and void these entries.",
    kind: "action",
  },
  {
    key: "sales.offline.view",
    moduleKey: "sales",
    label: "View offline sales",
    description: "Open the offline invoices page and batch history.",
    kind: "route",
    routePattern: "/sales/offline",
  },
  {
    key: "sales.offline.workbooks.manage",
    moduleKey: "sales",
    label: "Manage offline invoice numbers",
    description: "Issue, replace, or retire the reserved offline invoice numbers.",
    kind: "action",
  },
  {
    key: "sales.offline.upload",
    moduleKey: "sales",
    label: "Upload offline sales",
    description: "Use the offline desk and send offline invoices to the office.",
    kind: "action",
  },
  {
    key: "sales.offline.review",
    moduleKey: "sales",
    label: "Review offline sales",
    description: "Review warnings and resolve offline invoice conflicts.",
    kind: "action",
  },
  {
    key: "sales.offline.post",
    moduleKey: "sales",
    label: "Post offline sales",
    description: "Post reviewed offline invoices into accounting.",
    kind: "action",
  },
  {
    key: "sales.people.view",
    moduleKey: "sales",
    label: "View sales people",
    description: "Open sales people routes.",
    kind: "route",
    routePattern: "/sales/people",
  },
  {
    key: "sales.people.manage",
    moduleKey: "sales",
    label: "Manage sales people",
    description: "Create and update sales people.",
    kind: "action",
  },
  {
    key: "sales.config.view",
    moduleKey: "sales",
    label: "View sales configurations",
    description: "Open sales configuration routes.",
    kind: "route",
    routePattern: "/sales/configurations",
  },
  {
    key: "sales.config.manage",
    moduleKey: "sales",
    label: "Manage sales configurations",
    description: "Update pricing, rates, and rules.",
    kind: "action",
  },
  {
    key: "sales.overview",
    moduleKey: "sales",
    label: "View sales overview",
    description: "Open sales dashboard and reports.",
    kind: "route",
    routePattern: "/sales/overview",
  },
  {
    key: "sales.orders.view",
    moduleKey: "sales",
    label: "View orders",
    description: "Open order booker order routes.",
    kind: "route",
    routePattern: "/sales/orders",
  },
  {
    key: "sales.orders.manage",
    moduleKey: "sales",
    label: "Manage orders",
    description: "Create and update orders.",
    kind: "action",
  },
  {
    key: "sales.recovery.view",
    moduleKey: "sales",
    label: "View outstanding recovery",
    description: "Open outstanding recovery routes.",
    kind: "route",
    routePattern: "/sales/recovery",
  },
  {
    key: "sales.recovery.manage",
    moduleKey: "sales",
    label: "Manage outstanding recovery",
    description: "Assign recovery people, log attempts, escalate.",
    kind: "action",
  },
  {
    key: "sales.ledger-adjustments.manage",
    moduleKey: "sales",
    label: "Record ledger adjustments",
    description:
      "Add, edit and delete manual debit or credit entries on a distributor's ledger, and print their vouchers. Approval is separate.",
    kind: "action",
  },
  {
    key: "finance.view",
    moduleKey: "finance",
    label: "View finance",
    description: "Open finance reporting routes.",
    kind: "route",
    routePattern: "/finance",
  },
  {
    key: "finance.manage",
    moduleKey: "finance",
    label: "Manage finance",
    description: "Create and update financial records.",
    kind: "action",
  },
  {
    key: "finance.payments.verify",
    moduleKey: "finance",
    label: "Approve incoming money",
    description: "Approve or reject every amount that comes in: customer payments, by-product sales and supplier refunds.",
    kind: "route",
    routePattern: "/finance/payment-verification",
  },
  {
    key: "finance.payments.reverse",
    moduleKey: "finance",
    label: "Reverse customer payments",
    description: "Reverse confirmed customer payments with a recorded reason.",
    kind: "action",
  },
  {
    key: "finance.refunds.issue",
    moduleKey: "finance",
    label: "Issue customer refunds",
    description: "Pay out customer store credit in cash or bank transfer.",
    kind: "action",
  },
  {
    key: "finance.expenses.approve",
    moduleKey: "finance",
    label: "Approve expenses",
    description: "Approve or reject recorded expenses; only approved ones take money from the account.",
    kind: "route",
    routePattern: "/finance/expense-approvals",
  },
  {
    key: "hr.view",
    moduleKey: "hr",
    label: "View HR & payroll",
    description: "Open HR and payroll routes.",
    kind: "route",
    routePattern: "/hr",
  },
  {
    key: "hr.manage",
    moduleKey: "hr",
    label: "Manage HR & payroll",
    description: "Create and update HR and payroll records.",
    kind: "action",
  },
  {
    key: "attendance.offline.view",
    moduleKey: "hr",
    label: "View offline attendance",
    description: "Open offline attendance workbook and import tools.",
    kind: "route",
    routePattern: "/hr/attendance/offline",
  },
  {
    key: "attendance.offline.workbooks.manage",
    moduleKey: "hr",
    label: "Manage offline attendance workbooks",
    description: "Issue, download, replace, and retire offline attendance workbooks.",
    kind: "action",
  },
  {
    key: "attendance.offline.upload",
    moduleKey: "hr",
    label: "Upload offline attendance workbooks",
    description: "Upload completed offline attendance workbooks for validation.",
    kind: "action",
  },
  {
    key: "attendance.offline.outage.confirm",
    moduleKey: "hr",
    label: "Confirm attendance outage windows",
    description: "Confirm factory outage windows before importing offline attendance.",
    kind: "action",
  },
  {
    key: "attendance.offline.import.review",
    moduleKey: "hr",
    label: "Review offline attendance imports",
    description: "Review validation results and approve offline attendance imports.",
    kind: "action",
  },
  {
    key: "attendance.offline.audit.view",
    moduleKey: "hr",
    label: "View offline attendance audit",
    description: "Open offline attendance import and correction audit history.",
    kind: "route",
    routePattern: "/hr/attendance/offline/audit",
  },
  {
    key: "attendance_terminal.scan",
    moduleKey: "hr",
    label: "Use attendance terminal",
    description: "Use the fixed QR attendance terminal to record employee punches.",
    kind: "route",
    routePattern: "/attendance/scan",
  },
  {
    key: "operator.view",
    moduleKey: "operator",
    label: "View operator interface",
    description: "Open the operator interface.",
    kind: "route",
    routePattern: "/operator",
  },
  {
    key: "operator.run.read",
    moduleKey: "operator",
    label: "View operator run detail",
    description: "Open the operator production run screen.",
    kind: "route",
    routePattern: "/operator/$runId",
  },
  {
    key: "operator.run.log",
    moduleKey: "operator",
    label: "Log production progress",
    description: "Record operator run progress.",
    kind: "action",
  },
  {
    key: "operator.run.complete",
    moduleKey: "operator",
    label: "Complete production runs",
    description: "Mark a run as completed from operator workflows.",
    kind: "action",
  },
  {
    key: "operator.run.fail",
    moduleKey: "operator",
    label: "Fail production runs",
    description: "Mark a run as failed from operator workflows.",
    kind: "action",
  },
  {
    key: "user-management.view",
    moduleKey: "user-management",
    label: "View user management",
    description: "Open the user management control plane.",
    kind: "route",
    routePattern: "/user-management",
  },
  {
    key: "user-management.users.manage",
    moduleKey: "user-management",
    label: "Manage users",
    description: "Create users, rotate passwords, ban, unban, and remove users.",
    kind: "action",
  },
  {
    key: "user-management.roles.manage",
    moduleKey: "rbac",
    label: "Manage roles and access",
    description: "Create, update, archive, and delete roles and permissions.",
    kind: "action",
  },
  {
    key: "reports.view",
    moduleKey: "reports",
    label: "View reports",
    description: "Open the reports module and generate operational reports.",
    kind: "route",
    routePattern: "/reports",
  },
  {
    key: "reports.loss.view",
    moduleKey: "reports",
    label: "View loss report",
    description: "Open the production loss report and print it.",
    kind: "route",
    routePattern: "/reports/production-loss",
  },
  {
    key: "reports.loss.limits.manage",
    moduleKey: "reports",
    label: "Manage loss limits",
    description: "Change the loss % limits that mark rows red in the production loss report.",
    kind: "action",
  },
  {
    key: "order-booker.view",
    moduleKey: "order-booker",
    label: "Access order booker portal",
    description: "Open the self-service order booker portal.",
    kind: "route",
    routePattern: "/order-booker",
  },
  {
    key: "order-booker.orders.manage",
    moduleKey: "order-booker",
    label: "Manage own orders",
    description: "Create and view own orders in the portal.",
    kind: "action",
  },
  {
    key: "order-booker.trips.manage",
    moduleKey: "order-booker",
    label: "Manage own trips",
    description: "Log and view own trips in the portal.",
    kind: "action",
  },
  {
    key: "order-booker.recoveries.manage",
    moduleKey: "order-booker",
    label: "Record own recoveries",
    description:
      "Record payments recovered from shopkeepers against own previously booked orders.",
    kind: "action",
  },
];

export const PERMISSION_DEFINITION_MAP = Object.fromEntries(
  PERMISSION_DEFINITIONS.map((permission) => [permission.key, permission]),
) as Record<PermissionKey, PermissionDefinition>;

/**
 * When one of these permissions is created for the first time, every role that already holds
 * the mapped permission gets it too, so nobody loses access on the day it ships. It runs once:
 * removing the permission from a role later is respected.
 */
export const PERMISSION_BACKFILLS: Partial<
  Record<PermissionKey, PermissionKey | readonly PermissionKey[]>
> = {
  "sales.returns.create": "sales.manage",
  "sales.returns.approve": "sales.manage",
  "inventory.returns.receive": "inventory.manage",
  "finance.refunds.issue": ["finance.manage", "inventory.returns.receive"],
  "finance.expenses.approve": "finance.manage",
  "inventory.returns.dispose": "inventory.returns.receive",
};

export type AppRoleSeed = {
  slug: SystemRoleSlug;
  name: string;
  description: string;
  isSystem: true;
  isArchived: false;
  priority: number;
  defaultLandingPath: string;
  permissionKeys: PermissionKey[] | ["*"];
};

export const SYSTEM_ROLE_SEEDS: AppRoleSeed[] = [
  {
    slug: "super-admin",
    name: "Super Admin",
    description: "Owns identity, roles, permissions, and every operational module.",
    isSystem: true,
    isArchived: false,
    priority: 100,
    defaultLandingPath: "/user-management",
    permissionKeys: ["*"],
  },
  {
    slug: "admin",
    name: "Admin",
    description: "Runs day-to-day business modules without access to role governance.",
    isSystem: true,
    isArchived: false,
    priority: 80,
    defaultLandingPath: "/dashboard",
    permissionKeys: [
      "dashboard.view",
      "dashboard.activity-timeline",
      "dashboard.activity-timeline.manage",
      "manufacturing.view",
      "manufacturing.manage",
      "manufacturing.run.read",
      "manufacturing.run.manage",
      "manufacturing.qc.read",
      "manufacturing.qc.manage",
      "inventory.view",
      "inventory.manage",
      "inventory.stock-reconciliation.manage",
      "inventory.returns.receive",
      "inventory.returns.dispose",
      "suppliers.view",
      "suppliers.manage",
      "sales.view",
      "sales.manage",
      "sales.returns.create",
      "sales.returns.approve",
      "sales.people.view",
      "sales.people.manage",
      "sales.config.view",
      "sales.config.manage",
      "sales.overview",
      "sales.orders.view",
      "sales.orders.manage",
      "sales.recovery.view",
      "sales.recovery.manage",
      "sales.ledger-adjustments.manage",
      "sales.offline.view",
      "sales.offline.workbooks.manage",
      "sales.offline.upload",
      "sales.offline.review",
      "sales.offline.post",
      "order-booker.view",
      "order-booker.recoveries.manage",
      "finance.view",
      "finance.manage",
      "finance.payments.verify",
      "finance.payments.reverse",
      "finance.refunds.issue",
      "finance.expenses.approve",
      "hr.view",
      "hr.manage",
      "attendance.offline.view",
      "attendance.offline.workbooks.manage",
      "attendance.offline.upload",
      "attendance.offline.outage.confirm",
      "attendance.offline.import.review",
      "attendance.offline.audit.view",
      "operator.view",
      "operator.run.read",
      "operator.run.log",
      "operator.run.complete",
      "operator.run.fail",
      "reports.view",
      "reports.loss.view",
      "reports.loss.limits.manage",
    ],
  },
  {
    slug: "finance-manager",
    name: "Finance Manager",
    description: "Owns finance and customer-facing sales operations.",
    isSystem: true,
    isArchived: false,
    priority: 60,
    defaultLandingPath: "/finance/accounts",
    permissionKeys: [
      "sales.view",
      "sales.manage",
      "sales.returns.create",
      "sales.returns.approve",
      "sales.people.view",
      "sales.people.manage",
      "sales.config.view",
      "sales.config.manage",
      "sales.overview",
      "sales.orders.view",
      "sales.orders.manage",
      "sales.recovery.view",
      "sales.recovery.manage",
      "sales.ledger-adjustments.manage",
      "sales.offline.view",
      "sales.offline.review",
      "sales.offline.post",
      "finance.view",
      "finance.manage",
      "finance.payments.verify",
      "finance.payments.reverse",
      "finance.refunds.issue",
      "finance.expenses.approve",
    ],
  },
  {
    slug: "operator",
    name: "Operator",
    description: "Operates active production runs from the operator interface only.",
    isSystem: true,
    isArchived: false,
    priority: 20,
    defaultLandingPath: "/operator",
    permissionKeys: [
      "operator.view",
      "operator.run.read",
      "operator.run.log",
      "operator.run.complete",
      "operator.run.fail",
    ],
  },
  {
    slug: "attendance-terminal",
    name: "Attendance Terminal",
    description: "Dedicated kiosk account for QR attendance scanning only.",
    isSystem: true,
    isArchived: false,
    priority: 15,
    defaultLandingPath: "/attendance/scan",
    permissionKeys: ["attendance_terminal.scan"],
  },
  {
    slug: "order-booker",
    name: "Order Booker",
    description: "Self-service portal for order bookers to manage orders, trips, recoveries, and view commissions.",
    isSystem: true,
    isArchived: false,
    priority: 10,
    defaultLandingPath: "/order-booker",
    permissionKeys: [
      "order-booker.view",
      "order-booker.orders.manage",
      "order-booker.trips.manage",
      "order-booker.recoveries.manage",
      "sales.orders.view",
    ],
  },
];

export const LEGACY_ROLE_FALLBACKS: Record<string, SystemRoleSlug> = {
  "super-admin": "super-admin",
  admin: "admin",
  "finance-manager": "finance-manager",
  operator: "operator",
  "order-booker": "order-booker",
  "attendance-terminal": "attendance-terminal",
};

export const ROUTE_PERMISSION_RULES: Array<{
  matcher: RegExp;
  permissions: PermissionKey[];
}> = [
  {
    matcher: /^\/dashboard(?:\/.*)?$/,
    permissions: ["dashboard.view"],
  },
  {
    matcher: /^\/manufacturing\/qc(?:\/.*)?$/,
    permissions: [
      "manufacturing.qc.read",
      "manufacturing.qc.manage",
      "manufacturing.view",
      "manufacturing.manage",
    ],
  },
  {
    matcher: /^\/manufacturing\/mixing\/[^/]+$/,
    permissions: ["manufacturing.run.read", "manufacturing.view"],
  },
  {
    matcher: /^\/manufacturing(?:\/.*)?$/,
    permissions: ["manufacturing.view"],
  },
  {
    matcher: /^\/inventory\/factory-floor\/?$/,
    permissions: ["inventory.view", "operator.view"],
  },
  {
    matcher: /^\/inventory\/lab-reports\/?$/,
    permissions: [
      "inventory.lab-reports.view",
      "inventory.lab-reports.manage",
      "inventory.view",
    ],
  },
  {
    matcher: /^\/inventory(?:\/.*)?$/,
    permissions: ["inventory.view"],
  },
  {
    matcher: /^\/suppliers(?:\/.*)?$/,
    permissions: ["suppliers.view"],
  },
  {
    matcher: /^\/sales\/offline(?:\/.*)?$/,
    permissions: ["sales.offline.view"],
  },
  {
    matcher: /^\/sales\/people(?:\/.*)?$/,
    permissions: ["sales.people.view"],
  },
  {
    matcher: /^\/sales\/configurations(?:\/.*)?$/,
    permissions: ["sales.config.view"],
  },
  {
    matcher: /^\/sales\/overview(?:\/.*)?$/,
    permissions: ["sales.overview"],
  },
  {
    matcher: /^\/sales\/orders(?:\/.*)?$/,
    permissions: ["sales.orders.view"],
  },
  {
    matcher: /^\/sales\/recovery(?:\/.*)?$/,
    permissions: ["sales.recovery.view"],
  },
  {
    matcher: /^\/sales(?:\/.*)?$/,
    permissions: ["sales.view"],
  },
  {
    matcher: /^\/finance\/payment-verification\/?$/,
    permissions: ["finance.payments.verify"],
  },
  {
    matcher: /^\/finance\/expense-approvals\/?$/,
    permissions: ["finance.expenses.approve"],
  },
  {
    matcher: /^\/finance(?:\/.*)?$/,
    permissions: ["finance.view"],
  },
  {
    matcher: /^\/attendance\/scan\/?$/,
    permissions: ["attendance_terminal.scan"],
  },
  {
    matcher: /^\/hr\/attendance\/offline(?:\/.*)?$/,
    permissions: ["attendance.offline.view"],
  },
  {
    matcher: /^\/hr(?:\/.*)?$/,
    permissions: ["hr.view"],
  },
  {
    matcher: /^\/operator\/(?:mixing|packaging)\/[^/]+$/,
    permissions: ["operator.run.read", "manufacturing.run.read", "manufacturing.run.manage"],
  },
  {
    matcher: /^\/operator(?:\/.*)?$/,
    permissions: ["operator.view", "manufacturing.run.manage"],
  },
  {
    matcher: /^\/user-management(?:\/.*)?$/,
    permissions: ["user-management.view", "user-management.roles.manage"],
  },
  {
    matcher: /^\/reports\/production-loss(?:\/.*)?$/,
    permissions: ["reports.loss.view"],
  },
  {
    matcher: /^\/reports(?:\/.*)?$/,
    permissions: ["reports.view"],
  },
  {
    matcher: /^\/order-booker(?:\/.*)?$/,
    permissions: ["order-booker.view"],
  },
];

export const MODULE_PERMISSION_GROUPS: Record<
  ModuleKey,
  { view?: PermissionKey; manage?: PermissionKey; accent: string }
> = {
  dashboard: { view: "dashboard.view", accent: "violet" },
  manufacturing: {
    view: "manufacturing.view",
    manage: "manufacturing.manage",
    accent: "amber",
  },
  inventory: { view: "inventory.view", manage: "inventory.manage", accent: "cyan" },
  suppliers: { view: "suppliers.view", manage: "suppliers.manage", accent: "orange" },
  sales: { view: "sales.view", manage: "sales.manage", accent: "emerald" },
  "order-booker": {
    view: "order-booker.view",
    manage: "order-booker.orders.manage",
    accent: "lime",
  },
  finance: { view: "finance.view", manage: "finance.manage", accent: "sky" },
  hr: { view: "hr.view", manage: "hr.manage", accent: "rose" },
  operator: { view: "operator.view", manage: "operator.run.log", accent: "yellow" },
  "user-management": {
    view: "user-management.view",
    manage: "user-management.users.manage",
    accent: "fuchsia",
  },
  rbac: { manage: "user-management.roles.manage", accent: "indigo" },
  reports: { view: "reports.view", accent: "teal" },
};

export const ROLE_BADGE_STYLES: Record<string, string> = {
  "super-admin":
    "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300",
  admin: "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300",
  "finance-manager":
    "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  operator:
    "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  "attendance-terminal":
    "border-cyan-500/30 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300",
  "order-booker":
    "border-lime-500/30 bg-lime-500/10 text-lime-700 dark:text-lime-300",
};

export const LANDING_PATH_OPTIONS = [
  "/user-management",
  "/dashboard",
  "/dashboard/activity-timeline",
  "/manufacturing/mixing",
  "/manufacturing/packaging",
  "/manufacturing/qc",
  "/manufacturing/formulas",
  "/manufacturing/recipes",
  "/inventory/warehouses",
  "/inventory/factory-floor",
  "/inventory/lab-reports",
  "/inventory/returned-stock",
  "/suppliers",
  "/sales/new-invoice",
  "/sales/invoices",
  "/sales/offline",
  "/sales/orders",
  "/sales/returns",
  "/sales/customers",
  "/sales/people",
  "/sales/overview",
  "/sales/configurations",
  "/sales/reconciliation",
  "/sales/recovery",
  "/order-booker",
  "/finance/accounts",
  "/finance/expenses",
  "/finance/expenses/settings",
  "/finance/expense-approvals",
  "/finance/other-income",
  "/finance/by-products",
  "/finance/ledger",
  "/finance/payment-verification",
  "/reports",
  "/reports/sales",
  "/reports/collections",
  "/reports/outstanding",
  "/reports/expenses",
  "/reports/purchases",
  "/reports/salaries",
  "/reports/production-loss",
  "/reports/profit-loss",
  "/reports/monthly",
  "/hr/employees",
  "/hr/attendance",
  "/hr/attendance/offline",
  "/hr/approvals",
  "/hr/payroll",
  "/hr/settings",
  "/attendance/scan",
  "/operator",
] as const;

export function normalizePathname(pathname: string) {
  if (!pathname) return "/";
  return pathname === "/" ? pathname : pathname.replace(/\/+$/, "");
}

export function hasPermission(
  grantedPermissions: Iterable<string>,
  permission: PermissionKey,
) {
  const set = grantedPermissions instanceof Set
    ? grantedPermissions
    : new Set(grantedPermissions);
  return set.has("*") || set.has(permission);
}

/** Full inventory access includes lab reports; lab staff can hold the report permissions alone. */
export const LAB_REPORT_READ_PERMISSIONS: PermissionKey[] = [
  "inventory.lab-reports.view",
  "inventory.lab-reports.manage",
  "inventory.view",
];
export const LAB_REPORT_MANAGE_PERMISSIONS: PermissionKey[] = [
  "inventory.lab-reports.manage",
  "inventory.manage",
];

export function hasAnyPermission(
  grantedPermissions: Iterable<string>,
  permissions: PermissionKey[],
) {
  const set = new Set(grantedPermissions);
  return permissions.some((permission) => hasPermission(set, permission));
}

export function canAccessPath(
  pathname: string,
  grantedPermissions: Iterable<string>,
) {
  const normalizedPathname = normalizePathname(pathname);
  const permissionSet = grantedPermissions instanceof Set
    ? grantedPermissions
    : new Set(grantedPermissions);

  const rule = ROUTE_PERMISSION_RULES.find(({ matcher }) =>
    matcher.test(normalizedPathname),
  );

  if (!rule) {
    return true;
  }

  return rule.permissions.some((permission) =>
    hasPermission(permissionSet, permission),
  );
}

export function getAccessibleNavigationItems(
  items: NavigationItem[],
  grantedPermissions: Iterable<string>,
): NavigationItem[] {
  return items.reduce<NavigationItem[]>((acc, item) => {
    const childItems = item.items
      ? getAccessibleNavigationItems(item.items, grantedPermissions)
      : undefined;
    const canOpenSelf = canAccessPath(item.url, grantedPermissions);

    if (canOpenSelf || (childItems && childItems.length > 0)) {
      acc.push({
        ...item,
        items: childItems,
      });
    }

    return acc;
  }, []);
}

export function getFirstAccessiblePath(grantedPermissions: Iterable<string>) {
  const permissionSet = grantedPermissions instanceof Set
    ? grantedPermissions
    : new Set(grantedPermissions);

  const preferredPaths = [
    "/user-management",
    "/dashboard",
    "/finance/accounts",
    "/sales/customers",
    "/order-booker",
    "/attendance/scan",
    "/operator",
    "/manufacturing/mixing",
    "/manufacturing/qc",
    "/inventory/warehouses",
    "/inventory/lab-reports",
    "/hr/employees",
    "/suppliers",
  ];

  return (
    preferredPaths.find((path) => canAccessPath(path, permissionSet)) ?? "/"
  );
}
