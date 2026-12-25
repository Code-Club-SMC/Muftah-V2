import { z } from "zod";

export const COMPANY_NTN_MAX_LENGTH = 20;

/** The company's tax number as printed on invoices. Empty means "do not print it". */
export const companyNtnSchema = z
  .string()
  .trim()
  .max(COMPANY_NTN_MAX_LENGTH, `NTN can be at most ${COMPANY_NTN_MAX_LENGTH} characters.`)
  // Also keeps the value safe to place in the print window's HTML.
  .regex(/^[A-Za-z0-9-]*$/, "NTN can only have letters, numbers and dashes.");
