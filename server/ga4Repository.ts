import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { Ga4Identity, Ga4Status } from "./ga4Contracts";
import { Ga4Error } from "./ga4Contracts";

export type Ga4Credential = {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  subject: string;
  clientId: string;
  scopes: string[];
};
export type Ga4Connection = Ga4Identity & {
  status: Ga4Status;
  provider: "google" | "google_analytics" | null;
  envelope: string | null;
};
type Result = { rows: Record<string, any>[] };
export type Ga4DbClient = {
  query: (sql: string, params?: any[]) => Promise<Result>;
  release: () => void;
};
export type Ga4DbPool = { connect: () => Promise<Ga4DbClient> };
export type Ga4Session = {
  connection: Ga4Connection;
  activate: (provider: "google" | "google_analytics", credential: Ga4Credential) => Promise<Ga4Connection>;
  save: (credential: Ga4Credential) => Promise<void>;
  invalidate: (status: "disconnected" | "reauthorization_required") => Promise<void>;
};
export type Ga4Repository = {
  locked: <T>(userId: string, operation: (session: Ga4Session) => Promise<T>) => Promise<T>;
  eligible: (identity: Ga4Identity) => Promise<boolean>;
  decrypt: (connection: Ga4Connection) => Ga4Credential;
};

// Separate cryptographic purpose and full member/connection/client/generation AAD.
export function createGa4Repository(pool: Ga4DbPool, secret: string, clientId: string): Ga4Repository {
  if (secret.length < 32 || !clientId) throw new Ga4Error("GA4_CONFIGURATION");
  const key = createHash("sha256").update(`thinkwithblack/ga4/credential/v1:${secret}`).digest();
  const aad = (c: Ga4Identity) => Buffer.from(JSON.stringify([
    "ga4-v1", c.userId, c.connectionId, clientId, c.generation,
  ]));
  const encrypt = (c: Ga4Identity, data: Ga4Credential) => {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(c));
    return [nonce, Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]),
      cipher.getAuthTag()].map(b => b.toString("base64url")).join(".");
  };
  const decrypt = (c: Ga4Connection): Ga4Credential => {
    try {
      if (!c.envelope) throw new Error();
      const [nonce, ciphertext, tag, extra] = c.envelope.split(".");
      if (!nonce || !ciphertext || !tag || extra) throw new Error();
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"));
      decipher.setAAD(aad(c));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      const data = JSON.parse(Buffer.concat([
        decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final(),
      ]).toString()) as Ga4Credential;
      if (!data.subject || data.clientId !== clientId || !data.accessToken ||
          !Number.isFinite(data.expiresAt) || !Array.isArray(data.scopes) ||
          data.scopes.some(s => typeof s !== "string")) throw new Error();
      return data;
    } catch { throw new Ga4Error("GA4_CREDENTIAL_INVALID", 409); }
  };
  const columns = `user_id AS "userId", connection_id AS "connectionId",
    generation, status, provider, credential_envelope AS envelope`;
  return {
    decrypt,
    async locked(userId, operation) {
      const db = await pool.connect();
      try {
        await db.query("BEGIN");
        // Serializes first connection creation too, not just existing-row updates.
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`ga4:${userId}`]);
        await db.query(`INSERT INTO ga4_connections (user_id) VALUES ($1)
          ON CONFLICT (user_id) DO NOTHING`, [userId]);
        const rows = await db.query(`SELECT ${columns} FROM ga4_connections WHERE user_id=$1 FOR UPDATE`, [userId]);
        const c = rows.rows[0] as Ga4Connection | undefined;
        if (!c || c.userId !== userId) throw new Ga4Error("GA4_CONNECTION_REJECTED", 404);
        const session: Ga4Session = {
          connection: c,
          async activate(provider, credential) {
            const next = { ...c, generation: c.generation + 1, status: "active" as const, provider };
            const envelope = encrypt(next, credential);
            await db.query(`UPDATE ga4_connections SET generation=$2, status='active',
              provider=$3, credential_envelope=$4, updated_at=now() WHERE user_id=$1`,
            [userId, next.generation, provider, envelope]);
            Object.assign(c, next, { envelope });
            return { ...c };
          },
          async save(credential) {
            const envelope = encrypt(c, credential);
            await db.query(`UPDATE ga4_connections SET credential_envelope=$2,
              updated_at=now() WHERE user_id=$1`, [userId, envelope]);
            c.envelope = envelope;
          },
          async invalidate(status) {
            await db.query(`UPDATE ga4_connections SET status=$2, credential_envelope=NULL,
              generation=generation+1, updated_at=now() WHERE user_id=$1`, [userId, status]);
            c.status = status; c.envelope = null; c.generation++;
          },
        };
        const result = await operation(session);
        await db.query("COMMIT");
        return result;
      } catch (e) {
        await db.query("ROLLBACK").catch(() => {});
        throw e;
      } finally { db.release(); }
    },
    async eligible(identity) {
      const db = await pool.connect();
      try {
        const result = await db.query(`SELECT 1 FROM ga4_connections
          WHERE user_id=$1 AND connection_id=$2 AND generation=$3 AND status='active'`,
        [identity.userId, identity.connectionId, identity.generation]);
        return result.rows.length === 1;
      } finally { db.release(); }
    },
  };
}
