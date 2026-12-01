import { z } from "zod";

export const GA4_ORIGIN = "https://eccal.thinkwithblack.com";
export const GA4_SCOPE = "https://www.googleapis.com/auth/analytics.readonly";
export const GA4_TOOL_TIMEOUT = 45_000;
export const GA4_OPERATIONS = [
  "list-properties", "get-property-details", "list-google-ads-links",
  "list-annotations", "get-metadata", "run-report", "run-realtime-report",
  "run-funnel-report", "run-conversions-report",
] as const;
export type Ga4Operation = typeof GA4_OPERATIONS[number];
export const ga4IdentitySchema = z.object({
  userId: z.string().min(1).max(256),
  connectionId: z.string().uuid(),
  generation: z.number().int().nonnegative(),
}).strict();
export const ga4DeadlineSchema = z.object({
  startedAtMs: z.number().finite(),
  deadlineAtMs: z.number().finite(),
}).strict().refine(v => v.deadlineAtMs - v.startedAtMs === GA4_TOOL_TIMEOUT);
export const ga4QuerySchema = ga4IdentitySchema.extend({
  deadline: ga4DeadlineSchema,
  propertyId: z.string().regex(/^[1-9]\d{0,19}$/).optional(),
  pageSize: z.number().int().min(1).max(200).optional(),
  pageToken: z.string().max(8192).optional(),
  filter: z.string().max(4096).optional(),
  report: z.record(z.unknown()).optional(),
}).strict();
export type Ga4Identity = z.infer<typeof ga4IdentitySchema>;
export type Ga4Query = z.infer<typeof ga4QuerySchema>;
export type Ga4Status = "active" | "disconnected" | "reauthorization_required";
export class Ga4Error extends Error {
  constructor(readonly code: string, readonly status = 503, readonly retryable = false) {
    super(code);
    this.name = "Ga4Error";
  }
}
export function ga4Fail(code: string, status = 400): never {
  throw new Ga4Error(code, status);
}
export function assertGa4Deadline(deadline: z.infer<typeof ga4DeadlineSchema>): void {
  if (deadline.startedAtMs > Date.now() + 1000 || Date.now() >= deadline.deadlineAtMs) {
    throw new Ga4Error("GA4_TIMEOUT", 504, true);
  }
}
