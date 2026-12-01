import { createGa4Repository } from "./ga4Repository";
import { createGa4Google, createGa4Transport } from "./ga4Google";
import { createGa4ReadService } from "./ga4ReadService";
import { Ga4Error } from "./ga4Contracts";

let runtime: Promise<ReturnType<typeof createGa4ReadService>> | undefined;
export function selectGa4SourceProvider(hasDedicated: boolean, selected?: "google" | "google_analytics" | null) {
  if (selected === "google_analytics" && !hasDedicated) return null;
  return selected ?? (hasDedicated ? "google_analytics" : "google");
}
export function loadGa4Runtime() {
  if (!runtime) runtime = (async () => {
    const client = process.env.GOOGLE_CLIENT_ID, secret = process.env.GOOGLE_CLIENT_SECRET;
    const key = process.env.TOKEN_ENCRYPTION_KEY;
    if (!client || !secret || !key || key.length < 32) throw new Ga4Error("GA4_CONFIGURATION");
    const { pool, db } = await import("./db");
    const { googleAnalyticsConnections, users } = await import("../shared/schema");
    const { eq } = await import("drizzle-orm");
    const { secureTokenService } = await import("./secureTokenService");
    const repository = createGa4Repository(pool, key, client);
    return createGa4ReadService({
      repository, google: createGa4Google(createGa4Transport(), client, secret),
      readSource: async (userId, selectedProvider) => {
        const [dedicated] = await db.select().from(googleAnalyticsConnections)
          .where(eq(googleAnalyticsConnections.userId, userId)).limit(1);
        // A selected dedicated account NEVER falls back, including missing/corrupt tokens.
        const provider = selectGa4SourceProvider(!!dedicated, selectedProvider);
        if (!provider) return null;
        const token = await secureTokenService.getPersistedAnalyticsToken(userId, provider);
        if (!token) {
          if (dedicated) throw new Ga4Error("GA4_REAUTHORIZATION_REQUIRED", 401);
          return null;
        }
        const [user] = await db.select({ googleId: users.googleId }).from(users).where(eq(users.id, userId)).limit(1);
        return { provider, token, expectedSubject: dedicated?.googleId ?? user?.googleId ?? null };
      },
    });
  })().catch(e => { runtime = undefined; throw e; });
  return runtime;
}

/** Before blocks re-import; after permits re-import only after the source change completed. */
export async function invalidateGa4Source(userId: string, provider?: "google" | "google_analytics",
  phase: "before" | "after" = "before", clearProvider = false) {
  const { pool } = await import("./db");
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`ga4:${userId}`]);
    const table = await db.query("SELECT to_regclass('public.ga4_connections') IS NOT NULL AS present");
    if (table.rows[0]?.present) await db.query(`UPDATE ga4_connections SET status=$3, generation=generation+1,
      credential_envelope=NULL, provider=CASE WHEN $4 THEN NULL ELSE provider END, updated_at=now() WHERE user_id=$1
      AND ($2::text IS NULL OR provider=$2)`, [userId, provider ?? null,
        phase === "before" ? "reauthorization_required" : "disconnected", clearProvider]);
    await db.query("COMMIT");
  } catch (e) {
    await db.query("ROLLBACK").catch(() => {});
    throw new Ga4Error("GA4_CONNECTION_UPDATE_FAILED");
  } finally { db.release(); }
}
