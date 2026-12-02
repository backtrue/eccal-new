import { GA4_OPERATIONS, Ga4Error, assertGa4Deadline, type Ga4Identity,
  type Ga4Operation, type Ga4Query } from "./ga4Contracts";
import type { Ga4Connection, Ga4Credential, Ga4Repository } from "./ga4Repository";
import type { createGa4Google } from "./ga4Google";

type Google = ReturnType<typeof createGa4Google>;
type Source = { provider: "google" | "google_analytics"; token: {
  accessToken: string; refreshToken?: string; expiresAt?: Date;
}; expectedSubject: string | null };
export type Ga4SourceReader = (userId: string, selectedProvider?: Ga4Connection["provider"]) => Promise<Source | null>;
const ADMIN = "https://analyticsadmin.googleapis.com";
const DATA = "https://analyticsdata.googleapis.com";
const record = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const invalid = (): never => { throw new Ga4Error("GA4_INVALID_RESPONSE", 502); };
const STATUS_FIELDS = (c: Ga4Connection) => ({ userId: c.userId, connectionId: c.connectionId,
  generation: c.generation, status: c.status, checkedAt: new Date().toISOString(),
  manageUrl: "https://eccal.thinkwithblack.com/settings" });

const REPORT_FIELDS = {
  "run-report": ["dateRanges", "dimensions", "metrics", "dimensionFilter", "metricFilter",
    "offset", "limit", "metricAggregations", "orderBys", "currencyCode", "cohortSpec",
    "keepEmptyRows", "comparisons", "returnPropertyQuota"],
  "run-realtime-report": ["dimensions", "metrics", "dimensionFilter", "metricFilter",
    "limit", "metricAggregations", "orderBys", "minuteRanges", "returnPropertyQuota"],
  "run-funnel-report": ["dateRanges", "funnel", "funnelBreakdown", "funnelNextAction",
    "funnelVisualizationType", "segments", "limit", "dimensionFilter", "returnPropertyQuota"],
  "run-conversions-report": ["dateRanges", "dimensions", "metrics", "dimensionFilter", "metricFilter",
    "offset", "limit", "metricAggregations", "orderBys", "currencyCode", "cohortSpec",
    "keepEmptyRows", "comparisons", "returnPropertyQuota", "conversionSpec"],
} as const;

export function validateGa4Report(op: Ga4Operation, value: unknown): Record<string, unknown> {
  if (!(op in REPORT_FIELDS) || !record(value)) throw new Ga4Error("GA4_INVALID_QUERY", 400);
  const allowed = REPORT_FIELDS[op as keyof typeof REPORT_FIELDS] as readonly string[];
  if (Object.keys(value).some(k => !allowed.includes(k))) throw new Ga4Error("GA4_INVALID_QUERY", 400);
  for (const field of ["offset", "limit"]) {
    if (value[field] !== undefined && (typeof value[field] !== "string" || !/^(0|[1-9]\d*)$/.test(value[field]) ||
        BigInt(value[field]) > BigInt("9223372036854775807") || (field === "limit" && BigInt(value[field]) === BigInt(0)))) {
      throw new Ga4Error("GA4_INVALID_QUERY", 400);
    }
  }
  if (op === "run-funnel-report") {
    if (!record(value.funnel) || !Array.isArray(value.funnel.steps) || !value.funnel.steps.length) {
      throw new Ga4Error("GA4_INVALID_QUERY", 400);
    }
  } else if (!Array.isArray(value.metrics) || !value.metrics.length ||
      value.metrics.some((m: unknown) => !record(m) || typeof m.name !== "string" || !m.name)) {
    throw new Ga4Error("GA4_INVALID_QUERY", 400);
  }
  if (op === "run-conversions-report" && value.conversionSpec !== undefined) {
    if (!record(value.conversionSpec) || Object.keys(value.conversionSpec).some(k =>
      !["conversionActions", "attributionModel"].includes(k))) throw new Ga4Error("GA4_INVALID_QUERY", 400);
    const { conversionActions, attributionModel } = value.conversionSpec;
    if (conversionActions !== undefined && (!Array.isArray(conversionActions) ||
        conversionActions.some((v: unknown) => typeof v !== "string" || !/^conversionActions\/[1-9]\d*$/.test(v)))) {
      throw new Ga4Error("GA4_INVALID_QUERY", 400);
    }
    if (attributionModel !== undefined && !["DATA_DRIVEN", "LAST_CLICK"].includes(attributionModel)) {
      throw new Ga4Error("GA4_INVALID_QUERY", 400);
    }
  }
  // A request can never specify auth, property, URL, headers or a write operation.
  // Google validates the remaining API-specific dimension/filter/segment semantics.
  return { ...value, returnPropertyQuota: true };
}

function rejectSecrets(value: unknown, credential: Ga4Credential, depth = 0): void {
  if (depth > 40) invalid();
  if (typeof value === "string") {
    if ([credential.accessToken, credential.refreshToken].some(s => s && s.length >= 8 && value.includes(s))) invalid();
  } else if (Array.isArray(value)) value.forEach(v => rejectSecrets(v, credential, depth + 1));
  else if (record(value)) {
    for (const [key, v] of Object.entries(value)) {
      if (/^(access_?token|refresh_?token|client_?secret|authorization|cookie|credential.*|__proto__|constructor)$/i.test(key)) invalid();
      rejectSecrets(v, credential, depth + 1);
    }
  }
}
const pick = (data: Record<string, any>, keys: readonly string[]) =>
  Object.fromEntries(keys.filter(k => data[k] !== undefined).map(k => [k, data[k]]));
function validateTable(data: Record<string, any>) {
  for (const key of ["dimensionHeaders", "metricHeaders", "rows", "totals", "maximums", "minimums"]) {
    if (data[key] !== undefined && !Array.isArray(data[key])) invalid();
  }
  if (data.rowCount !== undefined && (!Number.isSafeInteger(data.rowCount) || data.rowCount < 0)) invalid();
  if (data.metricHeaders?.some((h: unknown) => !record(h) || typeof h.name !== "string" || typeof h.type !== "string")) invalid();
  if (data.rows?.some((r: unknown) => !record(r) ||
      (r.metricValues !== undefined && (!Array.isArray(r.metricValues) ||
      r.metricValues.some((v: unknown) => !record(v) || (v.value !== undefined && typeof v.value !== "string")))))) invalid();
}
const TABLE_KEYS = ["dimensionHeaders", "metricHeaders", "rows", "totals", "maximums", "minimums",
  "rowCount", "metadata", "propertyQuota", "kind", "nextPageToken"];

function isEmptyConversionReport(data: Record<string, any>): boolean {
  return data.metadata?.section === "SECTION_ADVERTISING" &&
    ["dimensionHeaders", "metricHeaders", "rows", "totals", "maximums", "minimums"].every(key =>
      data[key] === undefined || (Array.isArray(data[key]) && data[key].length === 0)) &&
    (data.rowCount === undefined || data.rowCount === 0);
}

export function projectGa4Response(op: Ga4Operation, raw: Record<string, any>, property: string | undefined,
  credential: Ga4Credential) {
  rejectSecrets(raw, credential);
  let data: Record<string, any>;
  switch (op) {
    case "list-properties":
      if (raw.accountSummaries !== undefined && !Array.isArray(raw.accountSummaries)) invalid();
      for (const a of raw.accountSummaries ?? []) {
        if (!record(a) || typeof a.account !== "string" || !/^accounts\/[1-9]\d*$/.test(a.account) ||
            a.name !== `accountSummaries/${a.account.split("/")[1]}`) invalid();
        if (a.propertySummaries !== undefined && !Array.isArray(a.propertySummaries)) invalid();
        for (const p of a.propertySummaries ?? []) {
          if (!record(p) || typeof p.property !== "string" || !/^properties\/[1-9]\d*$/.test(p.property)) invalid();
        }
      }
      data = pick(raw, ["accountSummaries", "nextPageToken"]); break;
    case "get-property-details":
      if (raw.name !== property) invalid();
      data = pick(raw, ["name", "parent", "createTime", "updateTime", "displayName", "industryCategory",
        "timeZone", "currencyCode", "serviceLevel", "deleteTime", "expireTime", "account", "propertyType"]); break;
    case "list-google-ads-links":
    case "list-annotations": {
      const collection = op === "list-annotations" ? "reportingDataAnnotations" : "googleAdsLinks";
      if (raw[collection] !== undefined && !Array.isArray(raw[collection])) invalid();
      for (const r of raw[collection] ?? []) {
        if (!record(r) || typeof r.name !== "string" ||
            !r.name.startsWith(`${property}/${collection}/`) ||
            !/^[A-Za-z0-9_-]+$/.test(r.name.slice(`${property}/${collection}/`.length))) invalid();
      }
      data = pick(raw, [collection, "nextPageToken"]); break;
    }
    case "get-metadata":
      if (raw.name !== `${property}/metadata`) invalid();
      for (const k of ["dimensions", "metrics", "conversions", "comparisons"]) {
        if (raw[k] !== undefined && !Array.isArray(raw[k])) invalid();
      }
      data = pick(raw, ["name", "dimensions", "metrics", "conversions", "comparisons"]); break;
    case "run-funnel-report":
      if (!record(raw.funnelTable) || !record(raw.funnelVisualization)) invalid();
      validateTable(raw.funnelTable); validateTable(raw.funnelVisualization);
      data = { ...pick(raw, ["kind", "propertyQuota"]), funnelTable: pick(raw.funnelTable, TABLE_KEYS),
        funnelVisualization: pick(raw.funnelVisualization, TABLE_KEYS) }; break;
    default:
      validateTable(raw);
      if (!Array.isArray(raw.metricHeaders) &&
          !(op === "run-conversions-report" && isEmptyConversionReport(raw))) invalid();
      if (op === "run-conversions-report" && raw.metadata?.section !== "SECTION_ADVERTISING") {
        throw new Ga4Error("GA4_CONVERSIONS_NOT_AVAILABLE", 403);
      }
      data = pick(raw, TABLE_KEYS);
  }
  if (data.nextPageToken !== undefined && typeof data.nextPageToken !== "string") invalid();
  return data;
}

export function createGa4ReadService(d: { repository: Ga4Repository; google: Google; readSource: Ga4SourceReader }) {
  const status = async (userId: string, deadline: Ga4Query["deadline"]) => {
    assertGa4Deadline(deadline);
    const result = await d.repository.locked(userId, async session => {
      if (session.connection.status === "active") {
        try { d.repository.decrypt(session.connection); }
        catch (error) {
          if (!(error instanceof Ga4Error) || error.code !== "GA4_CREDENTIAL_INVALID") throw error;
          await session.invalidate("reauthorization_required");
        }
        return STATUS_FIELDS(session.connection);
      }
      if (session.connection.status !== "disconnected") return STATUS_FIELDS(session.connection);
      try {
        const source = await d.readSource(userId, session.connection.provider);
        if (!source) return STATUS_FIELDS(session.connection);
        const credential = await d.google.importToken(source.token, deadline.deadlineAtMs);
        if (source.expectedSubject && source.expectedSubject !== credential.subject) {
          throw new Ga4Error("GA4_GOOGLE_ACCOUNT_MISMATCH", 409);
        }
        const c = await session.activate(source.provider, credential);
        return STATUS_FIELDS(c);
      } catch (e) {
        if (e instanceof Ga4Error && ["GA4_SCOPE_REQUIRED", "GA4_REAUTHORIZATION_REQUIRED"].includes(e.code)) {
          await session.invalidate("reauthorization_required");
          return STATUS_FIELDS(session.connection);
        }
        throw e;
      }
    });
    assertGa4Deadline(deadline);
    return result;
  };
  const read = async (op: Ga4Operation, q: Ga4Query) => {
    let failure: unknown, result: unknown;
    try {
      assertGa4Deadline(q.deadline);
      if (!GA4_OPERATIONS.includes(op) || (op !== "list-properties" && !q.propertyId)) {
        throw new Ga4Error("GA4_INVALID_QUERY", 400);
      }
      const optional = Object.keys(q).filter(k => !["userId", "connectionId", "generation", "deadline"].includes(k));
      const allowed = op.startsWith("run-") ? ["propertyId", "report"]
        : op === "list-properties" ? ["pageSize", "pageToken"]
        : op === "get-metadata" || op === "get-property-details" ? ["propertyId"]
        : op === "list-annotations" ? ["propertyId", "pageSize", "pageToken", "filter"]
        : ["propertyId", "pageSize", "pageToken"];
      if (optional.some(k => !allowed.includes(k))) throw new Ga4Error("GA4_INVALID_QUERY", 400);
      const credentialOrError = await d.repository.locked(q.userId, async session => {
        const c = session.connection;
        if (c.connectionId !== q.connectionId || c.generation !== q.generation || c.status !== "active") {
          throw new Ga4Error("GA4_CONNECTION_REJECTED", 404);
        }
        let credential = d.repository.decrypt(c);
        try {
          if (credential.expiresAt <= Date.now() + 30_000) {
            credential = await d.google.refresh(credential, q.deadline.deadlineAtMs);
            await session.save(credential);
          }
          return credential;
        } catch (e) {
          if (e instanceof Ga4Error && ["GA4_SCOPE_REQUIRED", "GA4_REAUTHORIZATION_REQUIRED",
            "GA4_GOOGLE_ACCOUNT_MISMATCH"].includes(e.code)) {
            await session.invalidate("reauthorization_required");
            return e;
          }
          throw e;
        }
      });
      if (credentialOrError instanceof Ga4Error) throw credentialOrError;
      let credential = credentialOrError;
      let recoveredAccess = false;
      const request = async (url: string, report?: Record<string, unknown>): Promise<Record<string, any>> => {
        try { return await d.google.request(url,credential,q,report); }
        catch(e) {
          if(recoveredAccess || !credential.refreshToken || !(e instanceof Ga4Error) ||
              e.code!=="GA4_REAUTHORIZATION_REQUIRED")throw e;
          recoveredAccess=true;
          const refreshed=await d.repository.locked(q.userId,async session=>{
            const c=session.connection;
            if(c.connectionId!==q.connectionId||c.generation!==q.generation||c.status!=="active")
              return new Ga4Error("GA4_CONNECTION_REJECTED",409);
            const current=d.repository.decrypt(c);
            try {
              const next=current.accessToken!==credential.accessToken?current:
                await d.google.refresh(current,q.deadline.deadlineAtMs);
              if(next.subject!==credential.subject)throw new Ga4Error("GA4_GOOGLE_ACCOUNT_MISMATCH",409);
              await session.save(next);return next;
            }catch(error){
              if(error instanceof Ga4Error&&["GA4_REAUTHORIZATION_REQUIRED","GA4_SCOPE_REQUIRED","GA4_GOOGLE_ACCOUNT_MISMATCH"].includes(error.code))
                await session.invalidate("reauthorization_required");
              return error instanceof Ga4Error?error:new Ga4Error("GA4_UNAVAILABLE");
            }
          });
          if(refreshed instanceof Ga4Error)throw refreshed;
          credential=refreshed;
          return d.google.request(url,credential,q,report);
        }
      };
      const property = q.propertyId ? `properties/${q.propertyId}` : undefined;
      let propertyContext: Record<string, unknown> | null = null;
      // Recheck actual Google resource access using this pinned account on every read.
      if (property && op !== "get-property-details") {
        const details = projectGa4Response("get-property-details",
          await request(`${ADMIN}/v1beta/${property}`), property, credential);
        propertyContext = pick(details, ["timeZone", "currencyCode"]);
      }
      let url: string, report: Record<string, unknown> | undefined;
      if (op.startsWith("run-")) {
        report = validateGa4Report(op, q.report);
        const version = ["run-conversions-report", "run-funnel-report"].includes(op) ? "v1alpha" : "v1beta";
        const method = op === "run-funnel-report" ? "runFunnelReport"
          : op === "run-realtime-report" ? "runRealtimeReport" : "runReport";
        url = `${DATA}/${version}/${property}:${method}`;
      } else {
        url = op === "list-properties" ? `${ADMIN}/v1beta/accountSummaries`
          : op === "get-property-details" ? `${ADMIN}/v1beta/${property}`
          : op === "get-metadata" ? `${DATA}/v1alpha/${property}/metadata`
          : op === "list-annotations" ? `${ADMIN}/v1alpha/${property}/reportingDataAnnotations`
          : `${ADMIN}/v1beta/${property}/googleAdsLinks`;
        const parsed = new URL(url);
        if (["list-properties", "list-google-ads-links", "list-annotations"].includes(op)) {
          if (q.pageSize !== undefined) parsed.searchParams.set("pageSize", String(q.pageSize));
          if (q.pageToken !== undefined) parsed.searchParams.set("pageToken", q.pageToken);
          if (q.filter !== undefined && op === "list-annotations") parsed.searchParams.set("filter", q.filter);
        }
        url = parsed.toString();
      }
      const raw = await request(url, report);
      const data = projectGa4Response(op, raw, property, credential);
      if (report && op !== "run-funnel-report" &&
          !(op === "run-conversions-report" && isEmptyConversionReport(data))) {
        const expected = (report.metrics as Record<string, unknown>[])
          .filter(m => m.invisible !== true).map(m => m.name);
        const actual = data.metricHeaders.map((h: Record<string, unknown>) => h.name);
        if (JSON.stringify(expected) !== JSON.stringify(actual)) invalid();
      }
      if (op === "get-property-details") propertyContext = pick(data, ["timeZone", "currencyCode"]);
      result = { userId: q.userId, connectionId: q.connectionId, generation: q.generation,
        source: "google_analytics", operation: op, property: property ?? null, data,
        propertyContext,
        fetchedAt: new Date().toISOString(),
        pagination: { nextPageToken: data.nextPageToken ?? null, automatic: false,
          ...(report?.offset !== undefined ? { offset: report.offset } : {}),
          ...(report?.limit !== undefined ? { limit: report.limit } : {}) } };
    } catch (e) {
      failure = e;
      if (e instanceof Ga4Error && ["GA4_SCOPE_REQUIRED", "GA4_REAUTHORIZATION_REQUIRED"].includes(e.code)) {
        await d.repository.locked(q.userId, async session => {
          const c = session.connection;
          if (c.connectionId === q.connectionId && c.generation === q.generation && c.status === "active") {
            await session.invalidate("reauthorization_required");
          }
        });
      }
    }
    // Authoritative on ALL exits, including Google/refresh/parsing failures.
    if (!await d.repository.eligible(q)) throw new Ga4Error("GA4_CONNECTION_REJECTED", 409);
    assertGa4Deadline(q.deadline);
    if (failure) throw failure;
    return result;
  };
  return { status, read };
}
