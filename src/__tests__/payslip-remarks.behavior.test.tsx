import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render as rtlRender, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PayslipView } from "@/components/hr/payroll/payslip-view";
import { basePayslip } from "./fixtures/payslip-fixture";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn(), Link: (p: any) => p.children }));
afterEach(cleanup);
const render = (ui: ReactElement) => rtlRender(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
const remarks = "Dec Salary includes OTL exceptions from 16/11/2026 to 15/12/2026";

it("shows the advance left right above the remarks line", () => {
  render(<PayslipView showActions={false} payslip={{ ...basePayslip, remarks }} advance={{ left: "20000.00", cut: "10000.00" }} />);
  const note = screen.getByText("Advance left: Rs 20,000 (after Rs 10,000 cut from this salary)");
  expect(note.nextElementSibling).toBe(screen.getByText(remarks));
});

it("shows no advance line when there is no advance", () => {
  render(<PayslipView showActions={false} payslip={{ ...basePayslip, remarks }} advance={null} />);
  expect(screen.queryByText(/Advance left/)).toBeNull();
});

it("prints the bonus under the name HR gave it", () => {
  render(<PayslipView showActions={false} payslip={{ ...basePayslip, bonusAmount: "5000.00", bonusReason: "Attendance Award" }} />);
  expect(screen.getByText("Attendance Award")).toBeTruthy();
  cleanup();
  render(<PayslipView showActions={false} payslip={{ ...basePayslip, bonusAmount: "5000.00", bonusReason: null }} />);
  expect(screen.getByText("Eid Allowance")).toBeTruthy();
});
