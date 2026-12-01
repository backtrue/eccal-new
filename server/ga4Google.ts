import { GA4_SCOPE, Ga4Error, type Ga4Query } from "./ga4Contracts";
import type { Ga4Credential } from "./ga4Repository";

export type Ga4Transport = (url: string, init: RequestInit, deadline: number) => Promise<Record<string, any>>;
const object = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);

/** No Google error bodies, URLs containing credentials, or transport exceptions escape. */
export function createGa4Transport(fetcher: typeof fetch = fetch): Ga4Transport {
  return async (url, init, deadline) => {
    const timeout = Math.min(10_000, deadline - Date.now());
    if (timeout <= 0) throw new Ga4Error("GA4_TIMEOUT", 504, true);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetcher(url, { ...init, signal: controller.signal, redirect: "manual", cache: "no-store" });
      if (response.status >= 300 && response.status < 400) throw new Ga4Error("GA4_UPSTREAM_REDIRECT", 502);
      if (!response.ok) {
        // Classify only documented machine-readable reasons, never arbitrary messages.
        let reason = "";
        try {
          const reader = response.body?.getReader();
          const chunks: Uint8Array[] = [];
          let size = 0;
          if (reader) try {
            while (true) {
              const chunk = await reader.read();
              if (chunk.done) break;
              size += chunk.value.length;
              if (size > 16384) { await reader.cancel(); break; }
              chunks.push(chunk.value);
            }
          } finally { reader.releaseLock(); }
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          const reasons = parsed?.error?.details?.flatMap((d: any) => d.reason ? [d.reason] : []) ?? [];
          reason = reasons.includes("ACCESS_TOKEN_SCOPE_INSUFFICIENT") ? "scope"
            : reasons.includes("SERVICE_DISABLED") ? "disabled" : "";
        } catch { /* No raw upstream diagnostics. */ }
        if (reason === "scope") throw new Ga4Error("GA4_SCOPE_REQUIRED", 403);
        if (reason === "disabled") throw new Ga4Error("GA4_API_DISABLED", 403);
        if (response.status === 401 || ((url.endsWith("/token") || url.endsWith("/tokeninfo")) && response.status === 400)) {
          throw new Ga4Error("GA4_REAUTHORIZATION_REQUIRED", 401);
        }
        if (response.status === 403) throw new Ga4Error("GA4_RESOURCE_NOT_ELIGIBLE", 403);
        if (response.status === 404) throw new Ga4Error("GA4_RESOURCE_NOT_FOUND", 404);
        if (response.status === 429) throw new Ga4Error("GA4_QUOTA_EXCEEDED", 429, true);
        throw new Ga4Error(response.status === 400 ? "GA4_INVALID_QUERY" : "GA4_UPSTREAM_UNAVAILABLE",
          response.status === 400 ? 400 : 502, response.status >= 500);
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Ga4Error("GA4_INVALID_RESPONSE", 502);
      const parts: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          size += part.value.length;
          if (size > 1_048_576) {
            await reader.cancel();
            throw new Ga4Error("GA4_RESPONSE_TOO_LARGE", 502);
          }
          parts.push(part.value);
        }
      } finally { reader.releaseLock(); }
      const data = JSON.parse(Buffer.concat(parts).toString("utf8"));
      if (!object(data)) throw new Ga4Error("GA4_INVALID_RESPONSE", 502);
      return data;
    } catch (e) {
      if (e instanceof Ga4Error) throw e;
      throw new Ga4Error(controller.signal.aborted ? "GA4_TIMEOUT" : "GA4_UPSTREAM_UNAVAILABLE",
        controller.signal.aborted ? 504 : 502, true);
    } finally { clearTimeout(timer); }
  };
}

export function createGa4Google(transport: Ga4Transport, clientId: string, clientSecret: string) {
  const info = async (accessToken: string, deadline: number) => {
    const data = await transport("https://oauth2.googleapis.com/tokeninfo", {
      method: "POST", headers: { authorization: `Bearer ${accessToken}` },
    }, deadline);
    const scopes = typeof data.scope === "string" ? data.scope.split(" ").filter(Boolean) : [];
    if (data.aud !== clientId || typeof data.sub !== "string" || !data.sub) {
      throw new Ga4Error("GA4_GOOGLE_ACCOUNT_MISMATCH", 409);
    }
    if (!scopes.includes(GA4_SCOPE) && !scopes.includes("https://www.googleapis.com/auth/analytics")) {
      throw new Ga4Error("GA4_SCOPE_REQUIRED", 403);
    }
    const seconds=Number(data.expires_in);
    return { subject: data.sub as string, scopes,
      expiresAt:Number.isFinite(seconds)&&seconds>0?Date.now()+seconds*1000:undefined };
  };
  const refresh = async (credential: Ga4Credential, deadline: number): Promise<Ga4Credential> => {
    if (credential.clientId !== clientId) throw new Ga4Error("GA4_CONFIGURATION");
    if (!credential.refreshToken) {
      const verified=await info(credential.accessToken,deadline);
      if(verified.subject!==credential.subject)throw new Ga4Error("GA4_GOOGLE_ACCOUNT_MISMATCH",409);
      return {...credential,...verified,expiresAt:verified.expiresAt??Date.now()+60_000};
    }
    const data = await transport("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret,
        refresh_token: credential.refreshToken, grant_type: "refresh_token" }).toString(),
    }, deadline);
    if (typeof data.access_token !== "string" || !data.access_token || !Number.isFinite(data.expires_in) || data.expires_in <= 0 ||
        (data.refresh_token !== undefined && (typeof data.refresh_token !== "string" || !data.refresh_token))) {
      throw new Ga4Error("GA4_INVALID_RESPONSE", 502);
    }
    const verified = await info(data.access_token, deadline);
    if (verified.subject !== credential.subject) throw new Ga4Error("GA4_GOOGLE_ACCOUNT_MISMATCH", 409);
    return { ...credential, ...verified, accessToken: data.access_token,
      refreshToken: data.refresh_token ?? credential.refreshToken, expiresAt: Date.now() + data.expires_in * 1000 };
  };
  return {
    info, refresh,
    async importToken(token: {accessToken: string; refreshToken?: string; expiresAt?: Date}, deadline: number) {
      // Refresh first only if expired. Scope/client/subject are verified before binding.
      let accessToken = token.accessToken, refreshToken = token.refreshToken;
      let expiresAt = token.expiresAt?.getTime() ?? 0;
      const exchange=async()=>{
        if (!refreshToken) throw new Ga4Error("GA4_REAUTHORIZATION_REQUIRED", 401);
        const data = await transport("https://oauth2.googleapis.com/token", {
          method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret,
            refresh_token: refreshToken, grant_type: "refresh_token" }).toString(),
        }, deadline);
        if (typeof data.access_token !== "string" || !data.access_token || !Number.isFinite(data.expires_in) || data.expires_in <= 0 ||
            (data.refresh_token !== undefined && (typeof data.refresh_token !== "string" || !data.refresh_token))) {
          throw new Ga4Error("GA4_INVALID_RESPONSE", 502);
        }
        accessToken = data.access_token; refreshToken = data.refresh_token ?? refreshToken;
        expiresAt = Date.now() + data.expires_in * 1000;
      };
      let exchanged=false;
      if ((!accessToken || (expiresAt>0 && expiresAt<=Date.now()+30_000)) && refreshToken) {
        await exchange();exchanged=true;
      }
      let verified;
      try { verified=await info(accessToken,deadline); }
      catch(e) {
        if(exchanged||!refreshToken||!(e instanceof Ga4Error)||e.code!=="GA4_REAUTHORIZATION_REQUIRED")throw e;
        await exchange();verified=await info(accessToken,deadline);
      }
      return { accessToken, refreshToken, clientId, ...verified,
        expiresAt:verified.expiresAt??(expiresAt>Date.now()?expiresAt:Date.now()+60_000) };
    },
    async request(url: string, credential: Ga4Credential, q: Ga4Query, report?: Record<string, unknown>) {
      return transport(url, {
        method: report ? "POST" : "GET",
        headers: { authorization: `Bearer ${credential.accessToken}`, "content-type": "application/json" },
        ...(report ? { body: JSON.stringify(report) } : {}),
      }, q.deadline.deadlineAtMs);
    },
  };
}
