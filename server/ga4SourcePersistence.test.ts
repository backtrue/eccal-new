import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import { once } from "node:events";
import express from "express";
import type { SecureTokenPersistence, StoredTokenRecord } from "./secureTokenService";

process.env.DATABASE_URL = "postgresql://ga4_synthetic:synthetic@127.0.0.1:1/ga4_tests";
process.env.TOKEN_ENCRYPTION_KEY = "synthetic-ga4-persistence-key-at-least-32-bytes";
process.env.JWT_SECRET = "synthetic-ga4-callback-jwt-secret-at-least-32-bytes";
const { SecureTokenService, secureTokenService } = await import("./secureTokenService");
after(() => secureTokenService.destroy());

class SyntheticPersistence implements SecureTokenPersistence {
  record: StoredTokenRecord | null = null;
  failSave = false;
  failDelete = false;
  async findToken() { return this.record; }
  async saveToken(_userId: string, _provider: "google" | "facebook" | "google_analytics", token: StoredTokenRecord) {
    if (this.failSave) throw new Error(`${original.accessToken} ${original.refreshToken}: synthetic save failure`);
    const action = this.record ? "updated" as const : "inserted" as const;
    this.record = token;
    return action;
  }
  async deleteToken() {
    if (this.failDelete) throw new Error(`${original.accessToken} ${original.refreshToken}: synthetic delete failure`);
    this.record = null;
  }
}
const original = {
  accessToken: "synthetic-ga4-original-access",
  refreshToken: "synthetic-ga4-original-refresh",
  expiresAt: new Date(Date.now() + 3_600_000),
};

test("GA4 source creation reports a failed save and keeps the connection unpersisted", async t => {
  const errors = t.mock.method(console, "error", () => {});
  const persistence = new SyntheticPersistence();
  persistence.failSave = true;
  const service = new SecureTokenService(persistence);
  try {
    await assert.rejects(service.storeToken("member-a", "google_analytics", original), /GA4_CREDENTIAL_SAVE_FAILED/);
    assert.equal(await service.getToken("member-a", "google_analytics"), null);
    assert.equal(await service.getPersistedAnalyticsToken("member-a", "google_analytics"), null);
    assert.deepEqual(errors.mock.calls.map(c => c.arguments), [["GA4_CREDENTIAL_SAVE_FAILED"]]);
  } finally { service.destroy(); }
});

test("GA4 source replacement reports a failed save and restores the previous credential", async t => {
  const errors = t.mock.method(console, "error", () => {});
  const persistence = new SyntheticPersistence();
  const service = new SecureTokenService(persistence);
  try {
    await service.storeToken("member-a", "google_analytics", original);
    persistence.failSave = true;
    await assert.rejects(service.storeToken("member-a", "google_analytics", {
      ...original, accessToken: "synthetic-ga4-replacement-access",
    }), /GA4_CREDENTIAL_SAVE_FAILED/);
    assert.deepEqual(errors.mock.calls.map(c => c.arguments), [["GA4_CREDENTIAL_SAVE_FAILED"]]);
    assert.equal((await service.getToken("member-a", "google_analytics"))?.accessToken, original.accessToken);
    assert.equal((await service.getPersistedAnalyticsToken("member-a", "google_analytics"))?.accessToken, original.accessToken);
    const restarted = new SecureTokenService(persistence);
    try {
      assert.equal((await restarted.getPersistedAnalyticsToken("member-a", "google_analytics"))?.refreshToken, original.refreshToken);
    } finally { restarted.destroy(); }
  } finally { service.destroy(); }
});

test("GA4 source disconnect reports a failed delete and retains the persisted credential", async t => {
  const errors = t.mock.method(console, "error", () => {});
  const persistence = new SyntheticPersistence();
  const service = new SecureTokenService(persistence);
  try {
    await service.storeToken("member-a", "google_analytics", original);
    persistence.failDelete = true;
    await assert.rejects(service.deleteToken("member-a", "google_analytics"), /GA4_CREDENTIAL_DELETE_FAILED/);
    assert.deepEqual(errors.mock.calls.map(c => c.arguments), [["GA4_CREDENTIAL_DELETE_FAILED"]]);
    assert.equal((await service.getToken("member-a", "google_analytics"))?.accessToken, original.accessToken);
    assert.equal((await service.getPersistedAnalyticsToken("member-a", "google_analytics"))?.accessToken, original.accessToken);
  } finally { service.destroy(); }
});

for (const field of ["accessToken", "refreshToken"] as const) {
  test(`every GA4 credential read rejects corrupt ${field} even with a valid cache`, async t => {
    t.mock.method(console, "error", () => {});
    const persistence = new SyntheticPersistence();
    const service = new SecureTokenService(persistence);
    try {
      await service.storeToken("member-a", "google_analytics", original);
      persistence.record = { ...persistence.record!, [field]: `IDENTIFIABLE_CORRUPT_${field}` };
      await assert.rejects(service.getPersistedAnalyticsToken("member-a", "google_analytics"), /GA4_CREDENTIAL_INVALID/);
      await assert.rejects(service.getToken("member-a", "google_analytics"), /GA4_CREDENTIAL_INVALID/);
      await assert.rejects(service.hasValidToken("member-a", "google_analytics"), /GA4_CREDENTIAL_INVALID/);
    } finally { service.destroy(); }
  });
}

async function mountGa4Routes(t: TestContext, service: InstanceType<typeof SecureTokenService>) {
  const { db, pool } = await import("./db");
  const { setupGAConnection } = await import("./gaConnection");
  const { google } = await import("googleapis");
  t.mock.method(db, "select", (() => ({ from: () => ({ where: () => ({
    limit: async () => [{ userId: "member-a", googleEmail: "synthetic@example.invalid" }],
  }) }) })) as any);
  const connect = t.mock.method(pool, "connect", async () => { throw new Error("synthetic database connection guard"); });
  t.mock.method(secureTokenService, "getToken", service.getToken.bind(service));
  const store = t.mock.method(secureTokenService, "storeToken", async () => {});
  t.mock.method(google.auth.OAuth2.prototype, "getToken", (async () => ({ tokens: {
    access_token: "synthetic-ga4-callback-access", expiry_date: Date.now() + 3_600_000,
  } })) as any);
  t.mock.method(google, "oauth2", (() => ({ userinfo: { get: async () => ({
    data: { id: "synthetic-subject", email: "synthetic@example.invalid" },
  }) } })) as any);
  const app = express();
  app.use((req, _res, next) => { (req as any).user = { id: "member-a" }; next(); });
  setupGAConnection(app);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { server.close(); await once(server, "close"); });
  return { base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, connect, store };
}

for (const field of ["accessToken", "refreshToken"] as const) {
  test(`GA4 status and OAuth callback reject corrupt ${field} before updating a connection`, async t => {
    t.mock.method(console, "error", () => {});
    const persistence = new SyntheticPersistence();
    const service = new SecureTokenService(persistence);
    t.after(() => service.destroy());
    await service.storeToken("member-a", "google_analytics", original);
    persistence.record = { ...persistence.record!, [field]: `IDENTIFIABLE_CORRUPT_${field}` };
    const stored = persistence.record;
    const routes = await mountGa4Routes(t, service);
    const status = await fetch(`${routes.base}/api/analytics/ga-connection`);
    assert.equal(status.status, 500);
    assert.deepEqual(await status.json(), { error: "Failed to fetch GA connection status" });
    const jwt = (await import("jsonwebtoken")).default;
    const state = jwt.sign({ sub: "member-a", purpose: "ga4-account-linking" }, process.env.JWT_SECRET!, { expiresIn: "10m" });
    const callback = await fetch(`${routes.base}/api/auth/google-analytics/callback?code=synthetic-code&state=${state}`, {
      redirect: "manual",
    });
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.get("location"), "/settings?ga_linked=error");
    assert.equal(routes.store.mock.calls.length, 0);
    assert.equal(routes.connect.mock.calls.length, 0);
    assert.equal(persistence.record, stored);
  });
}
