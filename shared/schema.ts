import {
  pgTable,
  text,
  varchar,
  timestamp,
  integer,
  decimal,
  numeric,
  boolean,
  jsonb,
  index,
  uniqueIndex,
  check,
  foreignKey,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

// Session storage table for authentication
export const sessions = pgTable(
  "sessions",
  {
    sid: varchar("sid").primaryKey(),
    sess: jsonb("sess").notNull(),
    expire: timestamp("expire").notNull(),
  },
  (table) => [index("IDX_session_expire").on(table.expire)],
);

export const thinkwithblackDashboardSnapshots = pgTable("thinkwithblack_dashboard_snapshots", {
  hash: varchar("hash", { length: 64 }).primaryKey(),
  body: text("body").notNull(),
  capturedAt: timestamp("captured_at", { withTimezone: true }).notNull().defaultNow(),
});

// User storage table for Google OAuth
export const users = pgTable("users", {
  id: varchar("id").primaryKey().notNull().$defaultFn(() => crypto.randomUUID()), // Auto-generate UUID
  email: varchar("email").unique(),
  name: varchar("name"), // Full name for SSO
  firstName: varchar("first_name"),
  lastName: varchar("last_name"),
  profileImageUrl: varchar("profile_image_url"),
  // OAuth tokens moved to secure storage - no longer stored in plain text
  // Google OAuth info (non-sensitive metadata only)
  googleId: varchar("google_id"), // Google user ID (public identifier)
  // Meta/Facebook Ad Account Integration
  metaAccessToken: varchar("meta_access_token"), // Facebook access token for API calls
  metaAdAccountId: varchar("meta_ad_account_id"),
  metaBusinessType: varchar("meta_business_type", { enum: ["ecommerce", "consultation", "lead_generation"] }).default("ecommerce"),
  membershipLevel: varchar("membership_level", { length: 15 }).default("free").notNull(), // "free", "pro", or "founders"
  membershipExpires: timestamp("membership_expires"), // null for free, date for pro
  campaignPlannerUsage: integer("campaign_planner_usage").default(0).notNull(), // Track usage count
  // Stripe Integration
  stripeCustomerId: varchar("stripe_customer_id"), // Stripe customer ID
  stripeSubscriptionId: varchar("stripe_subscription_id"), // Current subscription ID
  subscriptionStatus: varchar("subscription_status"), // "active", "canceled", "incomplete", etc.
  // Sub-service integration
  service: varchar("service"), // Track which service the user signed up from
  credits: integer("credits").default(30).notNull(), // User credits for services
  lastLoginAt: timestamp("last_login_at"), // Track last login time
  // Admin access control
  isAdmin: boolean("is_admin").default(false).notNull(), // Admin privileges
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const emailMarketingPreferences = pgTable(
  "email_marketing_preferences",
  {
    userId: varchar("user_id")
      .primaryKey()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: varchar("status", {
      enum: ["pending", "subscribed", "unsubscribed"],
    }).default("pending").notNull(),
    consentVersion: varchar("consent_version", { length: 40 }),
    consentedAt: timestamp("consented_at"),
    unsubscribedAt: timestamp("unsubscribed_at"),
    source: varchar("source", {
      enum: ["first_login_prompt", "settings", "resend_webhook"],
    }),
    resendContactId: varchar("resend_contact_id"),
    resendSyncStatus: varchar("resend_sync_status", {
      enum: ["not_required", "pending", "synced", "failed"],
    }).default("not_required").notNull(),
    lastSyncError: text("last_sync_error"),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => [
    check(
      "email_marketing_preferences_status_check",
      sql`${table.status} IN ('pending', 'subscribed', 'unsubscribed')`,
    ),
    check(
      "email_marketing_preferences_source_check",
      sql`${table.source} IS NULL OR ${table.source} IN ('first_login_prompt', 'settings', 'resend_webhook')`,
    ),
    check(
      "email_marketing_preferences_sync_status_check",
      sql`${table.resendSyncStatus} IN ('not_required', 'pending', 'synced', 'failed')`,
    ),
  ],
);

export const emailMarketingConsentEvents = pgTable(
  "email_marketing_consent_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: varchar("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: varchar("status", {
      enum: ["subscribed", "unsubscribed"],
    }).notNull(),
    source: varchar("source", {
      enum: ["first_login_prompt", "settings", "resend_webhook"],
    }).notNull(),
    consentVersion: varchar("consent_version", { length: 40 }).notNull(),
    externalEventId: varchar("external_event_id"),
    occurredAt: timestamp("occurred_at").defaultNow().notNull(),
  },
  (table) => [
    index("email_marketing_consent_events_user_id_idx").on(table.userId),
    uniqueIndex("email_marketing_consent_events_external_event_id_idx").on(
      table.externalEventId,
    ),
    check(
      "email_marketing_consent_events_status_check",
      sql`${table.status} IN ('subscribed', 'unsubscribed')`,
    ),
    check(
      "email_marketing_consent_events_source_check",
      sql`${table.source} IN ('first_login_prompt', 'settings', 'resend_webhook')`,
    ),
  ],
);

export const aeoCoursePurchases = pgTable(
  "aeo_course_purchases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    courseSlug: text("course_slug").notNull().default("seo-101"),
    source: text("source").notNull().default("aeo-class-admin-sync"),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("aeo_course_purchases_email_course_slug_idx").on(
      table.email,
      table.courseSlug,
    ),
    check(
      "aeo_course_purchases_course_slug_check",
      sql`${table.courseSlug} = 'seo-101'`,
    ),
    check(
      "aeo_course_purchases_source_check",
      sql`${table.source} = 'aeo-class-admin-sync'`,
    ),
  ],
);

export type AeoCoursePurchase = typeof aeoCoursePurchases.$inferSelect;
export type InsertAeoCoursePurchase = typeof aeoCoursePurchases.$inferInsert;

export const mcpAuthCodes = pgTable(
  "mcp_auth_codes",
  {
    codeHash: text("code_hash").primaryKey(),
    loginStateHash: text("login_state_hash").notNull().unique(),
    userId: varchar("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    audience: text("audience").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("mcp_auth_codes_expires_at_idx").on(table.expiresAt),
    check(
      "mcp_auth_codes_code_hash_check",
      sql`${table.codeHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "mcp_auth_codes_login_state_hash_check",
      sql`${table.loginStateHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "mcp_auth_codes_audience_check",
      sql`${table.audience} = 'https://mcp.thinkwithblack.com/mcp'`,
    ),
  ],
);

export type McpAuthCode = typeof mcpAuthCodes.$inferSelect;
export type InsertMcpAuthCode = typeof mcpAuthCodes.$inferInsert;

export type GscStoredEncryptedEnvelope = Readonly<{
  formatVersion: number;
  nonce: string;
  ciphertext: string;
  authTag: string;
}>;

export const gscConnections = pgTable(
  "gsc_connections",
  {
    connectionId: uuid("connection_id").primaryKey().defaultRandom(),
    userId: varchar("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    googleClientId: text("google_client_id").notNull(),
    googleSubjectHash: text("google_subject_hash"),
    credentialEnvelope:
      jsonb("credential_envelope").$type<GscStoredEncryptedEnvelope>(),
    status: varchar("status", {
      length: 32,
      enum: ["disconnected", "active", "reauthorization_required"],
    })
      .default("disconnected")
      .notNull(),
    generation: integer("generation").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("gsc_connections_user_id_idx").on(table.userId),
    uniqueIndex("gsc_connections_connection_user_idx").on(
      table.connectionId,
      table.userId,
    ),
    uniqueIndex("gsc_connections_active_google_subject_idx")
      .on(table.googleClientId, table.googleSubjectHash)
      .where(sql`${table.googleSubjectHash} IS NOT NULL`),
    check(
      "gsc_connections_generation_check",
      sql`${table.generation} >= 0`,
    ),
    check(
      "gsc_connections_status_check",
      sql`${table.status} IN ('disconnected', 'active', 'reauthorization_required')`,
    ),
    check(
      "gsc_connections_active_material_check",
      sql`(${table.status} = 'active' AND ${table.googleSubjectHash} IS NOT NULL AND ${table.credentialEnvelope} IS NOT NULL) OR ${table.status} <> 'active'`,
    ),
    check(
      "gsc_connections_disconnected_material_check",
      sql`${table.status} <> 'disconnected' OR (${table.googleSubjectHash} IS NULL AND ${table.credentialEnvelope} IS NULL)`,
    ),
  ],
);

export const gscOauthFlows = pgTable(
  "gsc_oauth_flows",
  {
    flowId: uuid("flow_id").primaryKey().defaultRandom(),
    connectionId: uuid("connection_id").notNull(),
    userId: varchar("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expectedGeneration: integer("expected_generation").notNull(),
    googleClientId: text("google_client_id").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    status: varchar("status", {
      length: 24,
      enum: [
        "intent_pending",
        "oauth_pending",
        "processing",
        "completed",
        "cancelled",
      ],
    }).notNull(),
    ticketHash: text("ticket_hash").notNull(),
    stateHash: text("state_hash"),
    sessionProofHash: text("session_proof_hash"),
    oidcNonceHash: text("oidc_nonce_hash"),
    encryptedPkceVerifier:
      jsonb("encrypted_pkce_verifier").$type<GscStoredEncryptedEnvelope>(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.connectionId, table.userId],
      foreignColumns: [gscConnections.connectionId, gscConnections.userId],
      name: "gsc_oauth_flows_connection_owner_fk",
    }).onDelete("cascade"),
    uniqueIndex("gsc_oauth_flows_ticket_hash_idx").on(table.ticketHash),
    uniqueIndex("gsc_oauth_flows_state_hash_idx").on(table.stateHash),
    index("gsc_oauth_flows_owner_status_idx").on(
      table.userId,
      table.connectionId,
      table.expectedGeneration,
      table.status,
    ),
    check(
      "gsc_oauth_flows_generation_check",
      sql`${table.expectedGeneration} >= 0`,
    ),
    check(
      "gsc_oauth_flows_status_check",
      sql`${table.status} IN ('intent_pending', 'oauth_pending', 'processing', 'completed', 'cancelled')`,
    ),
    check(
      "gsc_oauth_flows_ticket_hash_check",
      sql`${table.ticketHash} ~ '^[A-Za-z0-9_-]{43}$'`,
    ),
    check(
      "gsc_oauth_flows_state_hash_check",
      sql`${table.stateHash} IS NULL OR ${table.stateHash} ~ '^[A-Za-z0-9_-]{43}$'`,
    ),
    check(
      "gsc_oauth_flows_session_hash_check",
      sql`${table.sessionProofHash} IS NULL OR ${table.sessionProofHash} ~ '^[A-Za-z0-9_-]{43}$'`,
    ),
    check(
      "gsc_oauth_flows_nonce_hash_check",
      sql`${table.oidcNonceHash} IS NULL OR ${table.oidcNonceHash} ~ '^[A-Za-z0-9_-]{43}$'`,
    ),
    check(
      "gsc_oauth_flows_expiry_check",
      sql`${table.expiresAt} > ${table.createdAt} AND ${table.expiresAt} <= ${table.createdAt} + interval '10 minutes'`,
    ),
    check(
      "gsc_oauth_flows_material_check",
      sql`(${table.status} = 'intent_pending' AND ${table.stateHash} IS NULL AND ${table.sessionProofHash} IS NULL AND ${table.oidcNonceHash} IS NULL AND ${table.encryptedPkceVerifier} IS NULL AND ${table.consumedAt} IS NULL) OR (${table.status} = 'oauth_pending' AND ${table.stateHash} IS NOT NULL AND ${table.sessionProofHash} IS NOT NULL AND ${table.oidcNonceHash} IS NOT NULL AND ${table.encryptedPkceVerifier} IS NOT NULL AND ${table.consumedAt} IS NULL) OR (${table.status} IN ('processing', 'completed') AND ${table.stateHash} IS NOT NULL AND ${table.sessionProofHash} IS NOT NULL AND ${table.oidcNonceHash} IS NOT NULL AND ${table.encryptedPkceVerifier} IS NULL AND ${table.consumedAt} IS NOT NULL) OR (${table.status} = 'cancelled' AND ${table.encryptedPkceVerifier} IS NULL AND ${table.consumedAt} IS NOT NULL)`,
    ),
  ],
);

export type GscConnection = typeof gscConnections.$inferSelect;
export type InsertGscConnection = typeof gscConnections.$inferInsert;
export type GscOauthFlow = typeof gscOauthFlows.$inferSelect;
export type InsertGscOauthFlow = typeof gscOauthFlows.$inferInsert;

// GTM Read v1 persistence. This is intentionally separate from GSC; apply no
// migration in this change.
export const gtmConnections = pgTable("gtm_connections", {
  connectionId: uuid("connection_id").primaryKey().defaultRandom(),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  googleClientId: text("google_client_id").notNull(),
  googleSubjectHash: text("google_subject_hash"),
  credentialEnvelope: jsonb("credential_envelope"),
  status: varchar("status", { length: 32, enum: ["disconnected", "active", "reauthorization_required"] }).default("disconnected").notNull(),
  generation: integer("generation").default(0).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex("gtm_connections_user_id_idx").on(table.userId),
  uniqueIndex("gtm_connections_connection_user_idx").on(table.connectionId, table.userId),
  uniqueIndex("gtm_connections_active_google_subject_idx").on(table.googleClientId, table.googleSubjectHash).where(sql`${table.googleSubjectHash} IS NOT NULL`),
  check("gtm_connections_generation_check", sql`${table.generation} >= 0`),
  check("gtm_connections_status_check", sql`${table.status} IN ('disconnected', 'active', 'reauthorization_required')`),
  check("gtm_connections_active_material_check", sql`(${table.status} = 'active' AND ${table.googleSubjectHash} IS NOT NULL AND ${table.credentialEnvelope} IS NOT NULL) OR ${table.status} <> 'active'`),
  check("gtm_connections_disconnected_material_check", sql`${table.status} <> 'disconnected' OR (${table.googleSubjectHash} IS NULL AND ${table.credentialEnvelope} IS NULL)`),
]);

export const gtmOauthFlows = pgTable("gtm_oauth_flows", {
  flowId: uuid("flow_id").primaryKey().defaultRandom(),
  connectionId: uuid("connection_id").notNull(),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expectedGeneration: integer("expected_generation").notNull(),
  googleClientId: text("google_client_id").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  status: varchar("status", { length: 24, enum: ["intent_pending", "oauth_pending", "processing", "completed", "cancelled"] }).notNull(),
  ticketHash: text("ticket_hash").notNull(),
  stateHash: text("state_hash"),
  sessionProofHash: text("session_proof_hash"),
  oidcNonceHash: text("oidc_nonce_hash"),
  encryptedPkceVerifier: jsonb("encrypted_pkce_verifier"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  foreignKey({
    columns: [table.connectionId, table.userId],
    foreignColumns: [gtmConnections.connectionId, gtmConnections.userId],
    name: "gtm_oauth_flows_connection_owner_fk",
  }).onDelete("cascade"),
  uniqueIndex("gtm_oauth_flows_ticket_hash_idx").on(table.ticketHash),
  uniqueIndex("gtm_oauth_flows_state_hash_idx").on(table.stateHash),
  index("gtm_oauth_flows_owner_status_idx").on(table.userId, table.connectionId, table.expectedGeneration, table.status),
  check("gtm_oauth_flows_generation_check", sql`${table.expectedGeneration} >= 0`),
  check("gtm_oauth_flows_status_check", sql`${table.status} IN ('intent_pending', 'oauth_pending', 'processing', 'completed', 'cancelled')`),
  check("gtm_oauth_flows_ticket_hash_check", sql`${table.ticketHash} ~ '^[A-Za-z0-9_-]{43}$'`),
  check("gtm_oauth_flows_state_hash_check", sql`${table.stateHash} IS NULL OR ${table.stateHash} ~ '^[A-Za-z0-9_-]{43}$'`),
  check("gtm_oauth_flows_session_hash_check", sql`${table.sessionProofHash} IS NULL OR ${table.sessionProofHash} ~ '^[A-Za-z0-9_-]{43}$'`),
  check("gtm_oauth_flows_nonce_hash_check", sql`${table.oidcNonceHash} IS NULL OR ${table.oidcNonceHash} ~ '^[A-Za-z0-9_-]{43}$'`),
  check("gtm_oauth_flows_expiry_check", sql`${table.expiresAt} > ${table.createdAt} AND ${table.expiresAt} <= ${table.createdAt} + interval '10 minutes'`),
  check("gtm_oauth_flows_material_check", sql`(${table.status} = 'intent_pending' AND ${table.stateHash} IS NULL AND ${table.sessionProofHash} IS NULL AND ${table.oidcNonceHash} IS NULL AND ${table.encryptedPkceVerifier} IS NULL AND ${table.consumedAt} IS NULL) OR (${table.status} = 'oauth_pending' AND ${table.stateHash} IS NOT NULL AND ${table.sessionProofHash} IS NOT NULL AND ${table.oidcNonceHash} IS NOT NULL AND ${table.encryptedPkceVerifier} IS NOT NULL AND ${table.consumedAt} IS NULL) OR (${table.status} IN ('processing', 'completed') AND ${table.stateHash} IS NOT NULL AND ${table.sessionProofHash} IS NOT NULL AND ${table.oidcNonceHash} IS NOT NULL AND ${table.encryptedPkceVerifier} IS NULL AND ${table.consumedAt} IS NOT NULL) OR (${table.status} = 'cancelled' AND ${table.encryptedPkceVerifier} IS NULL AND ${table.consumedAt} IS NOT NULL)`),
]);

export type GtmConnection = typeof gtmConnections.$inferSelect;
export type InsertGtmConnection = typeof gtmConnections.$inferInsert;
export type GtmOauthFlow = typeof gtmOauthFlows.$inferSelect;
export type InsertGtmOauthFlow = typeof gtmOauthFlows.$inferInsert;

// Store user's e-commerce metrics
export const userMetrics = pgTable("user_metrics", {
  id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
  userId: varchar("user_id").notNull().references(() => users.id),
  averageOrderValue: decimal("average_order_value", { precision: 10, scale: 2 }),
  conversionRate: decimal("conversion_rate", { precision: 5, scale: 4 }), // e.g., 0.0125 for 1.25%
  dataSource: varchar("data_source", { length: 50 }), // 'google_analytics', 'google_ads', etc.
  gaResourceName: varchar("ga_resource_name", { length: 255 }),
  periodStart: timestamp("period_start").notNull(),
  periodEnd: timestamp("period_end").notNull(),
  rawData: jsonb("raw_data"), // Store the original API response
  createdAt: timestamp("created_at").defaultNow(),
});

// Credit system tables
export const userCredits = pgTable("user_credits", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: varchar("user_id").notNull().references(() => users.id),
  balance: integer("balance").notNull().default(5), // starting with 5 credits
  totalEarned: integer("total_earned").notNull().default(5), // total credits earned
  totalSpent: integer("total_spent").notNull().default(0), // total credits spent
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const creditTransactions = pgTable("credit_transactions", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: varchar("user_id").notNull().references(() => users.id),
  type: varchar("type").notNull(), // "earn" or "spend"
  amount: integer("amount").notNull(),
  source: varchar("source").notNull(), // "registration", "referral", "calculation", "admin_bonus"
  referralUserId: varchar("referral_user_id").references(() => users.id), // who referred this user (for referral credits)
  description: varchar("description"),
  createdAt: timestamp("created_at").defaultNow(),
});

// Referral system
export const userReferrals = pgTable("user_referrals", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  referrerId: varchar("referrer_id").notNull().references(() => users.id), // who made the referral
  referredUserId: varchar("referred_user_id").notNull().references(() => users.id), // who was referred
  referralCode: varchar("referral_code").notNull().unique(), // unique referral code
  creditAwarded: boolean("credit_awarded").notNull().default(false), // whether credit was given
  createdAt: timestamp("created_at").defaultNow(),
});

// Campaign Plans - Core table for campaign planning
export const campaignPlans = pgTable("campaign_plans", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: varchar("user_id").notNull().references(() => users.id),
  name: varchar("name").notNull(),
  description: text("description"),
  
  // Campaign Timeline
  startDate: timestamp("start_date").notNull(),
  endDate: timestamp("end_date").notNull(),
  totalDays: integer("total_days").notNull(),
  
  // Target Metrics
  targetRevenue: decimal("target_revenue", { precision: 15, scale: 2 }).notNull(),
  targetAov: decimal("target_aov", { precision: 10, scale: 2 }).notNull(),
  targetConversionRate: decimal("target_conversion_rate", { precision: 8, scale: 4 }).notNull(), // e.g., 2.5000 for 2.5%
  costPerClick: decimal("cost_per_click", { precision: 8, scale: 2 }).notNull(),
  
  // Calculated Results
  totalBudget: decimal("total_budget", { precision: 15, scale: 2 }),
  totalTraffic: integer("total_traffic"),
  totalOrders: integer("total_orders"),
  
  // Campaign Status
  status: varchar("status", { length: 20 }).default("draft").notNull(), // draft, active, completed, paused
  
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Campaign Periods - Budget allocation by period
export const campaignPeriods = pgTable("campaign_periods", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  campaignId: text("campaign_id").notNull().references(() => campaignPlans.id, { onDelete: "cascade" }),
  
  // Period Info
  name: varchar("name").notNull(), // "preheat", "launch", "main", "final", "repurchase"
  displayName: varchar("display_name").notNull(), // "預熱期", "啟動期", etc.
  orderIndex: integer("order_index").notNull(), // for sorting
  
  // Period Timeline
  startDate: timestamp("start_date").notNull(),
  endDate: timestamp("end_date").notNull(),
  durationDays: integer("duration_days").notNull(),
  
  // Budget Allocation
  budgetAmount: decimal("budget_amount", { precision: 15, scale: 2 }).notNull(),
  budgetPercentage: decimal("budget_percentage", { precision: 5, scale: 2 }).notNull(), // e.g., 25.50 for 25.5%
  dailyBudget: decimal("daily_budget", { precision: 10, scale: 2 }).notNull(),
  
  // Traffic Allocation
  trafficAmount: integer("traffic_amount").notNull(),
  trafficPercentage: decimal("traffic_percentage", { precision: 5, scale: 2 }).notNull(),
  dailyTraffic: integer("daily_traffic").notNull(),
  
  // Expected Results
  expectedOrders: integer("expected_orders").notNull(),
  expectedRevenue: decimal("expected_revenue", { precision: 15, scale: 2 }).notNull(),
  
  createdAt: timestamp("created_at").defaultNow(),
});

// Daily Budget Breakdown - Day-by-day allocation
export const dailyBudgets = pgTable("daily_budgets", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  campaignId: text("campaign_id").notNull().references(() => campaignPlans.id, { onDelete: "cascade" }),
  periodId: text("period_id").notNull().references(() => campaignPeriods.id, { onDelete: "cascade" }),
  
  // Daily Info
  date: timestamp("date").notNull(),
  dayOfCampaign: integer("day_of_campaign").notNull(), // 1, 2, 3, etc.
  
  // Budget & Traffic
  budget: decimal("budget", { precision: 10, scale: 2 }).notNull(),
  traffic: integer("traffic").notNull(),
  expectedOrders: integer("expected_orders").notNull(),
  expectedRevenue: decimal("expected_revenue", { precision: 12, scale: 2 }).notNull(),
  
  // Status tracking (for live campaigns)
  actualSpend: decimal("actual_spend", { precision: 10, scale: 2 }),
  actualTraffic: integer("actual_traffic"),
  actualOrders: integer("actual_orders"),
  actualRevenue: decimal("actual_revenue", { precision: 12, scale: 2 }),
  
  createdAt: timestamp("created_at").defaultNow(),
});

// Campaign Templates - Reusable campaign structures
export const campaignTemplates = pgTable("campaign_templates", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: varchar("user_id").references(() => users.id), // null for system templates
  name: varchar("name").notNull(),
  description: text("description"),
  isPublic: boolean("is_public").default(false).notNull(),
  
  // Template Structure (JSON)
  periodStructure: jsonb("period_structure").notNull(), // predefined period allocations
  defaultSettings: jsonb("default_settings"), // default CPC, conversion rates, etc.
  
  // Usage Stats
  useCount: integer("use_count").default(0).notNull(),
  
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Saved projects for PDCA cycle - Plan phase results stored here
export const savedProjects = pgTable("saved_projects", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: varchar("user_id").notNull().references(() => users.id),
  projectName: varchar("project_name").notNull(),
  projectType: varchar("project_type").notNull(), // e.g., "budget_calculator", "campaign_planner", etc.
  projectData: jsonb("project_data").notNull(), // flexible JSON storage for project-specific data
  lastCalculationResult: jsonb("last_calculation_result"), // store last calculation results
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// PDCA Plan Results - Calculator outcomes for future Check/Act phases
export const planResults = pgTable("plan_results", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: varchar("user_id").notNull().references(() => users.id),
  planName: varchar("plan_name").notNull(), // e.g., "10月預算", "Q4廣告計畫"
  
  // Original Input Data
  targetRevenue: decimal("target_revenue", { precision: 15, scale: 2 }).notNull(),
  averageOrderValue: decimal("average_order_value", { precision: 10, scale: 2 }).notNull(),
  conversionRate: decimal("conversion_rate", { precision: 5, scale: 4 }).notNull(),
  cpc: decimal("cpc", { precision: 6, scale: 2 }).notNull(),
  currency: varchar("currency").default("TWD").notNull(), // TWD, USD, JPY
  
  // Calculated Results
  requiredOrders: integer("required_orders").notNull(),
  monthlyTraffic: integer("monthly_traffic").notNull(),
  dailyTraffic: integer("daily_traffic").notNull(),
  monthlyAdBudget: decimal("monthly_ad_budget", { precision: 12, scale: 2 }).notNull(),
  dailyAdBudget: decimal("daily_ad_budget", { precision: 10, scale: 2 }).notNull(),
  targetRoas: decimal("target_roas", { precision: 5, scale: 2 }).notNull(),
  
  // Data Source Info
  gaPropertyId: varchar("ga_property_id"), // Google Analytics property used
  gaPropertyName: varchar("ga_property_name"),
  dataSource: varchar("data_source").default("manual").notNull(), // "manual", "google_analytics"
  
  // PDCA Integration
  pdcaPhase: varchar("pdca_phase").default("plan").notNull(), // "plan", "check", "act"
  isActive: boolean("is_active").default(true).notNull(), // for current active plan
  
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Facebook Ad Diagnosis Reports
export const adDiagnosisReports = pgTable("ad_diagnosis_reports", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: varchar("user_id").notNull().references(() => users.id),
  campaignId: varchar("campaign_id").notNull(), // Facebook Campaign ID
  campaignName: varchar("campaign_name").notNull(),
  
  // Target data from calculator
  targetDailyTraffic: integer("target_daily_traffic").notNull(),
  targetDailyBudget: decimal("target_daily_budget", { precision: 10, scale: 2 }).notNull(),
  targetCpa: decimal("target_cpa", { precision: 10, scale: 2 }).notNull(),
  targetRoas: decimal("target_roas", { precision: 5, scale: 2 }).notNull(),
  
  // Actual Facebook ad data
  actualDailyTraffic: integer("actual_daily_traffic").notNull(),
  actualDailySpend: decimal("actual_daily_spend", { precision: 10, scale: 2 }).notNull(),
  actualCtr: decimal("actual_ctr", { precision: 5, scale: 4 }).notNull(), // Click-through rate
  actualCpa: decimal("actual_cpa", { precision: 10, scale: 2 }).notNull(),
  actualRoas: decimal("actual_roas", { precision: 5, scale: 2 }).notNull(),
  
  // Diagnosis results
  overallHealthScore: integer("overall_health_score").notNull(), // 0-100
  trafficAchievementRate: decimal("traffic_achievement_rate", { precision: 5, scale: 2 }).notNull(),
  budgetUtilizationRate: decimal("budget_utilization_rate", { precision: 5, scale: 2 }).notNull(),
  
  // AI generated report
  aiDiagnosisReport: text("ai_diagnosis_report").notNull(), // Markdown format
  diagnosisStatus: varchar("diagnosis_status").default("completed").notNull(), // completed, processing, failed
  
  // High-performing ads data (JSON array)
  topPerformingAds: jsonb("top_performing_ads"), // Array of high-performing ads with CTR > average and impressions > 500
  
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Eccal V2 - 小黑幫你調廣告 Beta
export const companies = pgTable("companies", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: varchar("user_id").notNull().references(() => users.id),
  brandName: varchar("brand_name").notNull(),
  companyName: varchar("company_name"),
  websiteUrl: varchar("website_url"),
  industry: varchar("industry"),
  businessModel: varchar("business_model", {
    enum: ["ecommerce", "lead_generation", "consultation", "b2b", "other"],
  }).default("ecommerce").notNull(),
  primaryMarket: varchar("primary_market").default("TW").notNull(),
  currency: varchar("currency").default("TWD").notNull(),
  language: varchar("language").default("zh-TW").notNull(),
  description: text("description"),
  isActive: boolean("is_active").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const companyFinancialProfiles = pgTable("company_financial_profiles", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  averageOrderValue: decimal("average_order_value", { precision: 12, scale: 2 }),
  grossMarginRate: decimal("gross_margin_rate", { precision: 5, scale: 4 }),
  acceptableAdCostRate: decimal("acceptable_ad_cost_rate", { precision: 5, scale: 4 }),
  breakEvenRoas: decimal("break_even_roas", { precision: 8, scale: 2 }),
  targetRoas: decimal("target_roas", { precision: 8, scale: 2 }),
  targetCpa: decimal("target_cpa", { precision: 12, scale: 2 }),
  targetCpc: decimal("target_cpc", { precision: 8, scale: 2 }),
  conversionRate: decimal("conversion_rate", { precision: 8, scale: 4 }),
  ltv: decimal("ltv", { precision: 12, scale: 2 }),
  returnRate: decimal("return_rate", { precision: 5, scale: 4 }),
  shippingCostRate: decimal("shipping_cost_rate", { precision: 5, scale: 4 }),
  paymentFeeRate: decimal("payment_fee_rate", { precision: 5, scale: 4 }),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const companyAdAccounts = pgTable("company_ad_accounts", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  platform: varchar("platform").default("meta").notNull(),
  adAccountId: varchar("ad_account_id").notNull(),
  adAccountName: varchar("ad_account_name"),
  currency: varchar("currency"),
  timezone: varchar("timezone"),
  isActive: boolean("is_active").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const productProfiles = pgTable("product_profiles", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  sku: varchar("sku"),
  productName: varchar("product_name").notNull(),
  productUrl: varchar("product_url"),
  catalogId: varchar("catalog_id"),
  contentId: varchar("content_id"),
  price: decimal("price", { precision: 12, scale: 2 }),
  grossMarginRate: decimal("gross_margin_rate", { precision: 5, scale: 4 }),
  productRole: varchar("product_role", {
    enum: ["traffic_driver", "main_product", "profit_product", "repurchase_product", "bundle", "other"],
  }).default("main_product").notNull(),
  isConsumable: boolean("is_consumable").default(false),
  repurchaseCycleDays: integer("repurchase_cycle_days"),
  targetPersona: varchar("target_persona"),
  corePainPoint: text("core_pain_point"),
  mainBenefit: text("main_benefit"),
  fabeNotes: jsonb("fabe_notes"),
  relatedProductIds: text("related_product_ids").array(),
  notes: text("notes"),
  isActive: boolean("is_active").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const decisionRuleSets = pgTable("decision_rule_sets", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  companyId: text("company_id").references(() => companies.id, { onDelete: "cascade" }),
  name: varchar("name").default("default").notNull(),
  spendRateFullThreshold: decimal("spend_rate_full_threshold", { precision: 5, scale: 4 }).default("0.95").notNull(),
  initialJudgementImpressions: integer("initial_judgement_impressions").default(500).notNull(),
  stopLossImpressions: integer("stop_loss_impressions").default(8000).notNull(),
  minActiveAdsPerAdset: integer("min_active_ads_per_adset").default(3).notNull(),
  cpaWarningMultiplier: decimal("cpa_warning_multiplier", { precision: 5, scale: 2 }).default("1.20").notNull(),
  cpaStopMultiplier: decimal("cpa_stop_multiplier", { precision: 5, scale: 2 }).default("1.50").notNull(),
  roasWarningRatio: decimal("roas_warning_ratio", { precision: 5, scale: 2 }).default("0.80").notNull(),
  ctrWarningThreshold: decimal("ctr_warning_threshold", { precision: 5, scale: 2 }).default("1.00").notNull(),
  budgetIncreaseRatio: decimal("budget_increase_ratio", { precision: 5, scale: 2 }).default("0.20").notNull(),
  budgetDecreaseRatio: decimal("budget_decrease_ratio", { precision: 5, scale: 2 }).default("0.20").notNull(),
  observationWindowDays: integer("observation_window_days").default(3).notNull(),
  protectLearningPhase: boolean("protect_learning_phase").default(true).notNull(),
  avoidEditingExistingAds: boolean("avoid_editing_existing_ads").default(true).notNull(),
  notes: text("notes"),
  isDefault: boolean("is_default").default(false).notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const adActionRecommendations = pgTable("ad_action_recommendations", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: varchar("user_id").notNull().references(() => users.id),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  planResultId: text("plan_result_id").references(() => planResults.id),
  adAccountId: varchar("ad_account_id").notNull(),
  recommendationDate: timestamp("recommendation_date").defaultNow().notNull(),
  decisionMode: varchar("decision_mode", {
    enum: ["financial_decision", "technical_troubleshooting", "insufficient_data", "mixed"],
  }).notNull(),
  overallStatus: varchar("overall_status", {
    enum: ["can_scale", "observe", "needs_fix", "stop_loss", "insufficient_data"],
  }).notNull(),
  priority: varchar("priority", {
    enum: ["high", "medium", "low"],
  }).default("medium").notNull(),
  actionType: varchar("action_type", {
    enum: [
      "increase_budget",
      "decrease_budget",
      "pause_ad",
      "pause_adset",
      "move_budget",
      "add_creatives",
      "create_new_adset",
      "fix_tracking",
      "improve_landing_page",
      "observe",
      "other",
    ],
  }).notNull(),
  targetLevel: varchar("target_level", {
    enum: ["account", "campaign", "adset", "ad", "creative", "landing_page", "tracking"],
  }).notNull(),
  targetId: varchar("target_id"),
  targetName: varchar("target_name"),
  reasonSummary: text("reason_summary").notNull(),
  detailedReason: text("detailed_reason"),
  recommendedAction: text("recommended_action").notNull(),
  riskNote: text("risk_note"),
  metricsSnapshot: jsonb("metrics_snapshot").notNull(),
  ruleSnapshot: jsonb("rule_snapshot").notNull(),
  contextSnapshot: jsonb("context_snapshot"),
  approvalStatus: varchar("approval_status", {
    enum: ["pending", "approved", "rejected", "executed", "dismissed"],
  }).default("pending").notNull(),
  approvedAt: timestamp("approved_at"),
  executedAt: timestamp("executed_at"),
  rejectedAt: timestamp("rejected_at"),
  operatorNote: text("operator_note"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const adActionLogs = pgTable("ad_action_logs", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  recommendationId: text("recommendation_id").notNull().references(() => adActionRecommendations.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull().references(() => users.id),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  action: varchar("action", {
    enum: ["created", "approved", "rejected", "executed", "dismissed", "commented"],
  }).notNull(),
  note: text("note"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
});

export type UpsertUser = typeof users.$inferInsert;
export type User = typeof users.$inferSelect;
export type EmailMarketingPreference = typeof emailMarketingPreferences.$inferSelect;
export type EmailMarketingConsentEvent = typeof emailMarketingConsentEvents.$inferSelect;
export type InsertUserMetrics = typeof userMetrics.$inferInsert;
export type UserMetrics = typeof userMetrics.$inferSelect;

// Plan Results types for PDCA integration
export type InsertPlanResult = typeof planResults.$inferInsert;
export type PlanResult = typeof planResults.$inferSelect;
export type UserCredits = typeof userCredits.$inferSelect;
export type InsertUserCredits = typeof userCredits.$inferInsert;
export type CreditTransaction = typeof creditTransactions.$inferSelect;
export type InsertCreditTransaction = typeof creditTransactions.$inferInsert;
export type UserReferral = typeof userReferrals.$inferSelect;
export type InsertUserReferral = typeof userReferrals.$inferInsert;
export type SavedProject = typeof savedProjects.$inferSelect;
export type InsertSavedProject = typeof savedProjects.$inferInsert;
export type AdDiagnosisReport = typeof adDiagnosisReports.$inferSelect;
export type InsertAdDiagnosisReport = typeof adDiagnosisReports.$inferInsert;
export type Company = typeof companies.$inferSelect;
export type InsertCompany = typeof companies.$inferInsert;
export type CompanyFinancialProfile = typeof companyFinancialProfiles.$inferSelect;
export type InsertCompanyFinancialProfile = typeof companyFinancialProfiles.$inferInsert;
export type CompanyAdAccount = typeof companyAdAccounts.$inferSelect;
export type InsertCompanyAdAccount = typeof companyAdAccounts.$inferInsert;
export type ProductProfile = typeof productProfiles.$inferSelect;
export type InsertProductProfile = typeof productProfiles.$inferInsert;
export type DecisionRuleSet = typeof decisionRuleSets.$inferSelect;
export type InsertDecisionRuleSet = typeof decisionRuleSets.$inferInsert;
export type AdActionRecommendation = typeof adActionRecommendations.$inferSelect;
export type InsertAdActionRecommendation = typeof adActionRecommendations.$inferInsert;
export type AdActionLog = typeof adActionLogs.$inferSelect;
export type InsertAdActionLog = typeof adActionLogs.$inferInsert;

export const insertCompanySchema = createInsertSchema(companies).omit({
  id: true,
  userId: true,
  createdAt: true,
  updatedAt: true,
});
export const insertCompanyFinancialProfileSchema = createInsertSchema(companyFinancialProfiles).omit({
  id: true,
  companyId: true,
  createdAt: true,
  updatedAt: true,
});
export const insertCompanyAdAccountSchema = createInsertSchema(companyAdAccounts).omit({
  id: true,
  companyId: true,
  createdAt: true,
  updatedAt: true,
});
export const insertDecisionRuleSetSchema = createInsertSchema(decisionRuleSets).omit({
  id: true,
  companyId: true,
  createdAt: true,
  updatedAt: true,
});
export const insertAdActionRecommendationSchema = createInsertSchema(adActionRecommendations).omit({
  id: true,
  userId: true,
  recommendationDate: true,
  createdAt: true,
  updatedAt: true,
});

// Campaign Planner Types
export type CampaignPlan = typeof campaignPlans.$inferSelect;
export type InsertCampaignPlan = typeof campaignPlans.$inferInsert;
export type CampaignPeriod = typeof campaignPeriods.$inferSelect;
export type InsertCampaignPeriod = typeof campaignPeriods.$inferInsert;
export type DailyBudget = typeof dailyBudgets.$inferSelect;
export type InsertDailyBudget = typeof dailyBudgets.$inferInsert;
export type CampaignTemplate = typeof campaignTemplates.$inferSelect;
export type InsertCampaignTemplate = typeof campaignTemplates.$inferInsert;

// Campaign Planner Zod Schemas
export const insertCampaignPlanSchema = createInsertSchema(campaignPlans, {
  targetRevenue: z.number().min(0.01, "目標營收必須大於0"),
  targetAov: z.number().min(0.01, "目標客單價必須大於0"),
  targetConversionRate: z.number().min(0.01).max(100, "轉換率必須介於0.01%到100%之間"),
  costPerClick: z.number().min(0.01, "每次點擊成本必須大於0"),
});

export const insertCampaignPeriodSchema = createInsertSchema(campaignPeriods);
export const insertDailyBudgetSchema = createInsertSchema(dailyBudgets);
export const insertCampaignTemplateSchema = createInsertSchema(campaignTemplates);

export type InsertCampaignPlanType = z.infer<typeof insertCampaignPlanSchema>;
export type InsertCampaignPeriodType = z.infer<typeof insertCampaignPeriodSchema>;
export type InsertDailyBudgetType = z.infer<typeof insertDailyBudgetSchema>;
export type InsertCampaignTemplateType = z.infer<typeof insertCampaignTemplateSchema>;
export type UserBehavior = typeof userBehavior.$inferSelect;
export type InsertUserBehavior = typeof userBehavior.$inferInsert;
export type Announcement = typeof announcements.$inferSelect;
export type InsertAnnouncement = typeof announcements.$inferInsert;
export type ApiUsage = typeof apiUsage.$inferSelect;
export type InsertApiUsage = typeof apiUsage.$inferInsert;
export type ExportJob = typeof exportJobs.$inferSelect;
export type InsertExportJob = typeof exportJobs.$inferInsert;
export type SeoSettings = typeof seoSettings.$inferSelect;
export type InsertSeoSettings = typeof seoSettings.$inferInsert;
export type SystemLog = typeof systemLogs.$inferSelect;
export type InsertSystemLog = typeof systemLogs.$inferInsert;
export type AdminSettings = typeof adminSettings.$inferSelect;
export type InsertAdminSettings = typeof adminSettings.$inferInsert;



// SEO settings table for admin management
export const seoSettings = pgTable("seo_settings", {
  id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
  page: varchar("page", { length: 100 }).notNull().unique(), // e.g., "home", "calculator", "campaign-planner"
  title: varchar("title", { length: 200 }),
  description: varchar("description", { length: 500 }),
  keywords: varchar("keywords", { length: 300 }),
  ogTitle: varchar("og_title", { length: 200 }),
  ogDescription: varchar("og_description", { length: 500 }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// System logs table for monitoring
export const systemLogs = pgTable("system_logs", {
  id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
  level: varchar("level", { length: 20 }).notNull(), // "info", "warn", "error"
  message: text("message").notNull(),
  userId: varchar("user_id").references(() => users.id),
  ipAddress: varchar("ip_address", { length: 45 }),
  userAgent: varchar("user_agent", { length: 500 }),
  endpoint: varchar("endpoint", { length: 200 }),
  responseTime: integer("response_time"), // milliseconds
  statusCode: integer("status_code"),
  createdAt: timestamp("created_at").defaultNow(),
});

// Admin settings table
export const adminSettings = pgTable("admin_settings", {
  id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
  key: varchar("key", { length: 100 }).notNull().unique(),
  value: text("value"),
  description: varchar("description", { length: 300 }),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export type SeoSetting = typeof seoSettings.$inferSelect;
export type InsertSeoSetting = typeof seoSettings.$inferInsert;
export type SystemLogType = typeof systemLogs.$inferSelect;
export type InsertSystemLogType = typeof systemLogs.$inferInsert;
export type AdminSetting = typeof adminSettings.$inferSelect;
export type InsertAdminSetting = typeof adminSettings.$inferInsert;

// User behavior tracking table
export const userBehavior = pgTable("user_behavior", {
  id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
  userId: varchar("user_id").references(() => users.id),
  sessionId: varchar("session_id"),
  action: varchar("action", { length: 100 }).notNull(), // "page_view", "calculation", "login", "logout"
  page: varchar("page", { length: 100 }),
  feature: varchar("feature", { length: 100 }), // "calculator", "campaign_planner", etc.
  duration: integer("duration"), // seconds spent on page/feature
  metadata: jsonb("metadata"), // additional data like calculation inputs
  ipAddress: varchar("ip_address", { length: 45 }),
  userAgent: varchar("user_agent", { length: 500 }),
  createdAt: timestamp("created_at").defaultNow(),
});

// Announcements system table
export const announcements = pgTable("announcements", {
  id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
  title: varchar("title", { length: 200 }).notNull(),
  content: text("content").notNull(),
  type: varchar("type", { length: 20 }).default("info").notNull(), // "info", "warning", "success", "error"
  isActive: boolean("is_active").default(true).notNull(),
  targetAudience: varchar("target_audience", { length: 20 }).default("all").notNull(), // "all", "free", "pro"
  priority: integer("priority").default(0).notNull(), // higher number = higher priority
  startDate: timestamp("start_date"),
  endDate: timestamp("end_date"),
  createdBy: varchar("created_by").references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// API usage tracking table
export const apiUsage = pgTable("api_usage", {
  id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
  userId: varchar("user_id").references(() => users.id),
  service: varchar("service", { length: 50 }).notNull(), // "google_analytics", "google_oauth", etc.
  endpoint: varchar("endpoint", { length: 200 }),
  method: varchar("method", { length: 10 }),
  statusCode: integer("status_code"),
  responseTime: integer("response_time"),
  quotaUsed: integer("quota_used").default(1).notNull(),
  errorMessage: text("error_message"),
  ipAddress: varchar("ip_address", { length: 45 }),
  createdAt: timestamp("created_at").defaultNow(),
});

// Data export jobs table
export const exportJobs = pgTable("export_jobs", {
  id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
  userId: varchar("user_id").notNull().references(() => users.id),
  type: varchar("type", { length: 50 }).notNull(), // "users", "calculations", "behavior", "full"
  status: varchar("status", { length: 20 }).default("pending").notNull(), // "pending", "processing", "completed", "failed"
  fileName: varchar("file_name", { length: 200 }),
  fileSize: integer("file_size"),
  downloadUrl: varchar("download_url", { length: 500 }),
  filters: jsonb("filters"), // export criteria
  progress: integer("progress").default(0).notNull(), // 0-100
  errorMessage: text("error_message"),
  expiresAt: timestamp("expires_at"), // when download link expires
  createdAt: timestamp("created_at").defaultNow(),
  completedAt: timestamp("completed_at"),
});

// Marketing plans database tables
export const marketingPlans = pgTable("marketing_plans", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  fileName: varchar("file_name").notNull(),
  fileSize: integer("file_size"),
  fileType: varchar("file_type"),
  status: varchar("status", { enum: ["processing", "completed", "failed"] }).default("processing"),
  errorMessage: text("error_message"),
  uploadedBy: varchar("uploaded_by").references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
  completedAt: timestamp("completed_at"),
});

export const planAnalysisItems = pgTable("plan_analysis_items", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  planId: text("plan_id").notNull().references(() => marketingPlans.id, { onDelete: 'cascade' }),
  phase: varchar("phase", { enum: ["pre_heat", "campaign", "repurchase"] }).notNull(),
  strategySummary: text("strategy_summary").notNull(),
  isApproved: boolean("is_approved").default(false),
});

export type MarketingPlan = typeof marketingPlans.$inferSelect;
export type InsertMarketingPlan = typeof marketingPlans.$inferInsert;
export type PlanAnalysisItem = typeof planAnalysisItems.$inferSelect;
export type InsertPlanAnalysisItem = typeof planAnalysisItems.$inferInsert;

// Knowledge base tables for storing educational content
export const knowledgeCategories = pgTable("knowledge_categories", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  name: varchar("name").notNull(),
  description: text("description"),
  parentId: text("parent_id"),
  sortOrder: integer("sort_order").default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const knowledgeDocuments = pgTable("knowledge_documents", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  title: varchar("title").notNull(),
  content: text("content").notNull(),
  summary: text("summary"),
  categoryId: text("category_id").notNull().references(() => knowledgeCategories.id),
  tags: text("tags").array(), // Array of tags for easy searching
  source: varchar("source"), // Original file name or source
  documentType: varchar("document_type", { enum: ["lecture", "guide", "reference", "case_study"] }).notNull(),
  wordCount: integer("word_count"),
  language: varchar("language", { length: 10 }).default("zh-TW"),
  isPublished: boolean("is_published").default(true),
  viewCount: integer("view_count").default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const knowledgeSearchIndex = pgTable("knowledge_search_index", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  documentId: text("document_id").notNull().references(() => knowledgeDocuments.id, { onDelete: 'cascade' }),
  keywords: text("keywords").array(), // Extracted keywords for search
  concepts: text("concepts").array(), // Main concepts covered
  difficulty: varchar("difficulty", { enum: ["beginner", "intermediate", "advanced"] }),
  estimatedReadTime: integer("estimated_read_time"), // in minutes
  createdAt: timestamp("created_at").defaultNow(),
});

export type KnowledgeCategory = typeof knowledgeCategories.$inferSelect;
export type InsertKnowledgeCategory = typeof knowledgeCategories.$inferInsert;

// FABE 產品購買記錄表（新增，不影響現有系統）
export const fabeProducts = pgTable("fabe_products", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  name: varchar("name").notNull(), // "FABE × SPIN 話術練習系統"
  price: integer("price").notNull(), // 999 (TWD)
  originalPrice: integer("original_price"), // 2800 (TWD)
  type: varchar("type", { enum: ["annual_course", "lifetime_access", "monthly_subscription"] }).notNull(),
  description: text("description"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const fabePurchases = pgTable("fabe_purchases", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: varchar("user_id").notNull().references(() => users.id),
  productId: text("product_id").notNull().references(() => fabeProducts.id),
  purchaseAmount: integer("purchase_amount").notNull(), // 實際付款金額
  paymentMethod: varchar("payment_method", { enum: ["stripe", "manual", "other"] }).default("stripe"),
  paymentStatus: varchar("payment_status", { enum: ["pending", "completed", "failed", "refunded"] }).default("pending"),
  accessStartDate: timestamp("access_start_date").defaultNow(),
  accessEndDate: timestamp("access_end_date"), // null 表示永久存取
  stripePaymentIntentId: varchar("stripe_payment_intent_id"), // 對應 Stripe 記錄
  metadata: jsonb("metadata"), // 額外資訊如優惠碼等
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Eccal purchases tracking (for founders plan and cross-platform benefits)
export const eccalPurchases = pgTable("eccal_purchases", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: varchar("user_id").notNull().references(() => users.id),
  planType: varchar("plan_type", { enum: ["monthly", "annual", "founders"] }).notNull(),
  purchaseAmount: integer("purchase_amount").notNull(),
  paymentMethod: varchar("payment_method", { enum: ["stripe", "manual", "other"] }).default("stripe"),
  paymentStatus: varchar("payment_status", { enum: ["pending", "completed", "failed", "refunded"] }).default("pending"),
  stripePaymentIntentId: varchar("stripe_payment_intent_id"),
  stripeSubscriptionId: varchar("stripe_subscription_id"),
  subscriptionStatus: varchar("subscription_status", { enum: ["active", "canceled", "incomplete", "past_due"] }),
  accessStartDate: timestamp("access_start_date").defaultNow(),
  accessEndDate: timestamp("access_end_date"), // null for lifetime/founders
  // Cross-platform benefits
  fabeAccess: boolean("fabe_access").default(false), // whether this purchase grants fabe access
  fabeAccessSynced: boolean("fabe_access_synced").default(false), // sync status to fabe
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export type FabeProduct = typeof fabeProducts.$inferSelect;
export type InsertFabeProduct = typeof fabeProducts.$inferInsert;
export type FabePurchase = typeof fabePurchases.$inferSelect;
export type InsertFabePurchase = typeof fabePurchases.$inferInsert;
export type EccalPurchase = typeof eccalPurchases.$inferSelect;
export type InsertEccalPurchase = typeof eccalPurchases.$inferInsert;
export type KnowledgeDocument = typeof knowledgeDocuments.$inferSelect;
export type InsertKnowledgeDocument = typeof knowledgeDocuments.$inferInsert;
export type KnowledgeSearchIndex = typeof knowledgeSearchIndex.$inferSelect;
export type InsertKnowledgeSearchIndex = typeof knowledgeSearchIndex.$inferInsert;

// FB 廣告健檢系統相關表格
export const fbHealthChecks = pgTable('fb_health_checks', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id),
  adAccountId: text('ad_account_id').notNull(),
  adAccountName: text('ad_account_name').notNull(),
  planResultId: text('plan_result_id').references(() => planResults.id),
  industryType: text('industry_type').notNull(),
  
  // 實際數據 (過去28天)
  actualDailySpend: text('actual_daily_spend').notNull(),
  actualPurchases: integer('actual_purchases').notNull(),
  actualRoas: text('actual_roas').notNull(),
  actualCtr: text('actual_ctr').notNull(),
  actualImpressions: integer('actual_impressions').notNull(),
  actualClicks: integer('actual_clicks').notNull(),
  actualPurchaseValue: text('actual_purchase_value').notNull(),
  
  // 目標數據 (來自預算計劃)
  targetDailySpend: text('target_daily_spend').notNull(),
  targetPurchases: integer('target_purchases').notNull(),
  targetRoas: text('target_roas').notNull(),
  targetCtr: text('target_ctr').notNull(),
  
  // 健檢結果
  spendStatus: text('spend_status').notNull(), // 'achieved' | 'not_achieved'
  purchaseStatus: text('purchase_status').notNull(),
  roasStatus: text('roas_status').notNull(),
  ctrStatus: text('ctr_status').notNull(),
  
  // AI 建議
  spendAdvice: text('spend_advice'),
  purchaseAdvice: text('purchase_advice'),
  roasAdvice: text('roas_advice'),
  ctrAdvice: text('ctr_advice'),
  
  // NPS 評分功能
  npsScore: integer('nps_score'), // 1-10 分，null 表示未評分
  npsComment: text('nps_comment'), // 選填的評分意見
  npsSubmittedAt: timestamp('nps_submitted_at'), // 評分時間
  
  // 元數據
  dataStartDate: timestamp('data_start_date').notNull(),
  dataEndDate: timestamp('data_end_date').notNull(),
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

// 產業類型配置表
export const industryTypes = pgTable('industry_types', {
  id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
  name: text('name').notNull(),
  description: text('description'),
  targetRoas: numeric('target_roas', { precision: 10, scale: 2 }),
  targetCtr: numeric('target_ctr', { precision: 5, scale: 2 }),
  targetCpa: numeric('target_cpa', { precision: 10, scale: 2 }),
  targetDailySpend: numeric('target_daily_spend', { precision: 10, scale: 2 }),
  nameEn: text('name_en'),
  averageRoas: text('average_roas'),
  averageCtr: text('average_ctr'),
  createdAt: timestamp('created_at').defaultNow(),
});

export type FbHealthCheck = typeof fbHealthChecks.$inferSelect;
export type InsertFbHealthCheck = typeof fbHealthChecks.$inferInsert;
export type IndustryType = typeof industryTypes.$inferSelect;
export type InsertIndustryType = typeof industryTypes.$inferInsert;

export const insertFbHealthCheckSchema = createInsertSchema(fbHealthChecks).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertIndustryTypeSchema = createInsertSchema(industryTypes).omit({
  createdAt: true,
});

// Stripe payments and subscriptions table
export const stripePayments = pgTable("stripe_payments", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: varchar("user_id").notNull().references(() => users.id),
  stripePaymentIntentId: varchar("stripe_payment_intent_id").notNull().unique(),
  stripeCustomerId: varchar("stripe_customer_id").notNull(),
  stripeSubscriptionId: varchar("stripe_subscription_id"), // null for one-time payments
  amount: integer("amount").notNull(), // amount in cents
  currency: varchar("currency", { length: 3 }).default("usd").notNull(),
  status: varchar("status").notNull(), // "succeeded", "pending", "failed", etc.
  paymentType: varchar("payment_type").notNull(), // "monthly", "lifetime"
  description: varchar("description"),
  metadata: jsonb("metadata"), // additional payment info
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export type StripePayment = typeof stripePayments.$inferSelect;
export type InsertStripePayment = typeof stripePayments.$inferInsert;

export const insertStripePaymentSchema = createInsertSchema(stripePayments).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

// Unified Discount System Tables

// Service configuration for cross-platform discount system
export const serviceConfigs = pgTable("service_configs", {
  id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
  serviceName: varchar("service_name", { length: 50 }).unique().notNull(),
  serviceDisplayName: varchar("service_display_name", { length: 100 }),
  apiEndpoint: varchar("api_endpoint", { length: 255 }),
  webhookSecret: varchar("webhook_secret", { length: 255 }),
  isActive: boolean("is_active").default(true).notNull(),
  supportedCurrencies: text("supported_currencies").array().default(["TWD", "USD", "JPY"]),
  defaultCurrency: varchar("default_currency", { length: 10 }).default("TWD"),
  createdAt: timestamp("created_at").defaultNow(),
});

// Discount codes table with cross-service support
export const discountCodes = pgTable("discount_codes", {
  id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
  code: varchar("code", { length: 50 }).unique().notNull(),
  discountType: varchar("discount_type", { length: 20 }).notNull(), // 'percentage' or 'fixed'
  discountValue: decimal("discount_value", { precision: 10, scale: 2 }).notNull(),
  currency: varchar("currency", { length: 10 }).default("ALL"),
  
  // Cross-service control
  applicableServices: text("applicable_services").array().default(["eccal", "fabe"]),
  serviceSpecificRules: jsonb("service_specific_rules").default({}),
  
  // Usage limits
  usageLimit: integer("usage_limit"), // null = unlimited
  usedCount: integer("used_count").default(0).notNull(),
  perUserLimit: integer("per_user_limit").default(1).notNull(),
  minimumAmount: integer("minimum_amount"), // minimum amount in cents
  
  // Time control
  isActive: boolean("is_active").default(true).notNull(),
  validFrom: timestamp("valid_from"),
  validUntil: timestamp("valid_until"),
  
  // Management info
  description: text("description"),
  createdBy: varchar("created_by", { length: 255 }), // admin email
  campaignName: varchar("campaign_name", { length: 100 }),
  
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Cross-service discount usage tracking
export const discountUsages = pgTable("discount_usages", {
  id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
  discountCodeId: integer("discount_code_id").notNull().references(() => discountCodes.id),
  userId: varchar("user_id"), // may be null for guest users
  userEmail: varchar("user_email", { length: 255 }), // cross-service user identification
  serviceName: varchar("service_name", { length: 50 }).notNull(),
  
  // Amount information
  originalAmount: decimal("original_amount", { precision: 12, scale: 2 }).notNull(),
  discountAmount: decimal("discount_amount", { precision: 12, scale: 2 }).notNull(),
  finalAmount: decimal("final_amount", { precision: 12, scale: 2 }).notNull(),
  currency: varchar("currency", { length: 10 }).notNull(),
  
  // Transaction linking
  externalTransactionId: varchar("external_transaction_id", { length: 255 }),
  paymentStatus: varchar("payment_status", { length: 20 }).default("pending"), // pending, completed, failed
  
  // Metadata
  metadata: jsonb("metadata"),
  userAgent: text("user_agent"),
  ipAddress: varchar("ip_address", { length: 45 }), // supports IPv6
  
  usedAt: timestamp("used_at").defaultNow(),
});

// Type definitions for discount system
export type ServiceConfig = typeof serviceConfigs.$inferSelect;
export type InsertServiceConfig = typeof serviceConfigs.$inferInsert;

export type DiscountCode = typeof discountCodes.$inferSelect;
export type InsertDiscountCode = typeof discountCodes.$inferInsert;

export type DiscountUsage = typeof discountUsages.$inferSelect;
export type InsertDiscountUsage = typeof discountUsages.$inferInsert;

// Zod schemas for validation
export const insertServiceConfigSchema = createInsertSchema(serviceConfigs).omit({
  id: true,
  createdAt: true,
});

export const insertDiscountCodeSchema = createInsertSchema(discountCodes).omit({
  id: true,
  usedCount: true,
  createdAt: true,
  updatedAt: true,
});

export const insertDiscountUsageSchema = createInsertSchema(discountUsages).omit({
  id: true,
  usedAt: true,
});

export type InsertDiscountCodeType = z.infer<typeof insertDiscountCodeSchema>;
export type SelectDiscountCodeType = typeof discountCodes.$inferSelect;
export type InsertDiscountUsageType = z.infer<typeof insertDiscountUsageSchema>;
export type SelectDiscountUsageType = typeof discountUsages.$inferSelect;

// Meta廣告儀表板 - 廣告帳戶表
export const metaAdAccounts = pgTable("meta_ad_accounts", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: varchar("user_id").notNull().references(() => users.id),
  metaAccountId: varchar("meta_account_id").notNull(), // Facebook 廣告帳戶 ID
  accountName: varchar("account_name").notNull(),
  currency: varchar("currency", { length: 3 }).notNull(), // USD, TWD, JPY etc
  timezone: varchar("timezone").notNull(),
  accountStatus: varchar("account_status").notNull(), // ACTIVE, DISABLED
  businessType: varchar("business_type", { length: 20 }).notNull(), // ecommerce, consultation, lead_generation
  // accessToken moved to secure Replit Secrets - no longer stored in database
  // tokenExpires moved to secure storage - managed by OAuth refresh logic
  isActive: boolean("is_active").default(true).notNull(),
  lastSyncAt: timestamp("last_sync_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Meta廣告數據快照表 - 存儲每日/每小時的廣告數據
export const metaAdInsights = pgTable("meta_ad_insights", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  accountId: text("account_id").notNull().references(() => metaAdAccounts.id),
  
  // 廣告層級資訊
  campaignId: varchar("campaign_id"),
  campaignName: varchar("campaign_name"),
  adsetId: varchar("adset_id"),
  adsetName: varchar("adset_name"),
  adId: varchar("ad_id"),
  adName: varchar("ad_name"),
  
  // 時間和維度
  dateStart: timestamp("date_start").notNull(),
  dateEnd: timestamp("date_end").notNull(),
  level: varchar("level", { length: 20 }).notNull(), // campaign, adset, ad
  
  // 共同核心指標
  impressions: integer("impressions").default(0).notNull(),
  reach: integer("reach").default(0).notNull(),
  spend: decimal("spend", { precision: 15, scale: 2 }).default("0").notNull(),
  linkClicks: integer("link_clicks").default(0).notNull(),
  ctr: decimal("ctr", { precision: 8, scale: 4 }).default("0").notNull(), // Click-through rate
  cpc: decimal("cpc", { precision: 8, scale: 2 }).default("0").notNull(), // Cost per click
  
  // 電商指標
  viewContent: integer("view_content").default(0).notNull(),
  addToCart: integer("add_to_cart").default(0).notNull(),
  purchase: integer("purchase").default(0).notNull(),
  purchaseValue: decimal("purchase_value", { precision: 15, scale: 2 }).default("0").notNull(),
  costPerPurchase: decimal("cost_per_purchase", { precision: 10, scale: 2 }).default("0").notNull(),
  roas: decimal("roas", { precision: 8, scale: 4 }).default("0").notNull(), // Return on Ad Spend
  
  // 諮詢類指標
  messaging: integer("messaging").default(0).notNull(), // 訊息對話開始次數
  costPerMessaging: decimal("cost_per_messaging", { precision: 10, scale: 2 }).default("0").notNull(),
  
  // 名單類指標
  leads: integer("leads").default(0).notNull(), // 潛在顧客
  costPerLead: decimal("cost_per_lead", { precision: 10, scale: 2 }).default("0").notNull(),
  
  // 計算指標 (自動生成)
  atcRate: decimal("atc_rate", { precision: 8, scale: 4 }).default("0").notNull(), // AddToCart/ViewContent %
  pfRate: decimal("pf_rate", { precision: 8, scale: 4 }).default("0").notNull(), // Purchase/AddToCart %
  
  // 元數據
  currency: varchar("currency", { length: 3 }).notNull(),
  rawData: jsonb("raw_data"), // 存儲原始API響應
  syncedAt: timestamp("synced_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
});

// Meta廣告儀表板配置表
export const metaDashboardConfigs = pgTable("meta_dashboard_configs", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: varchar("user_id").notNull().references(() => users.id),
  accountId: text("account_id").notNull().references(() => metaAdAccounts.id),
  
  // 儀表板設置
  dashboardName: varchar("dashboard_name").notNull(),
  businessType: varchar("business_type", { length: 20 }).notNull(), // ecommerce, consultation, lead_generation
  defaultDateRange: varchar("default_date_range", { length: 20 }).default("last_30_days").notNull(),
  defaultLevel: varchar("default_level", { length: 20 }).default("campaign").notNull(), // campaign, adset, ad
  
  // 自定義顯示選項
  visibleMetrics: jsonb("visible_metrics"), // 自定義顯示的指標
  chartConfigs: jsonb("chart_configs"), // 圖表配置
  filterConfigs: jsonb("filter_configs"), // 篩選器配置
  
  isDefault: boolean("is_default").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// MetaAI分析報告表
export const metaAiAnalyses = pgTable("meta_ai_analyses", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: varchar("user_id").notNull().references(() => users.id),
  accountId: text("account_id").notNull().references(() => metaAdAccounts.id),
  
  // 分析配置
  analysisType: varchar("analysis_type", { length: 30 }).notNull(), // performance, optimization, trend
  dateRange: jsonb("date_range").notNull(), // {start, end}
  level: varchar("level", { length: 20 }).notNull(), // campaign, adset, ad
  businessType: varchar("business_type", { length: 20 }).notNull(),
  
  // AI分析結果
  analysisData: jsonb("analysis_data").notNull(), // 輸入到GPT的數據
  aiResponse: text("ai_response").notNull(), // GPT分析結果
  keyInsights: jsonb("key_insights"), // 結構化關鍵洞察
  recommendations: jsonb("recommendations"), // 結構化建議
  
  // 元數據
  gptModel: varchar("gpt_model", { length: 30 }).default("gpt-4-1106-preview").notNull(),
  tokenUsed: integer("token_used"),
  processingTime: integer("processing_time"), // 毫秒
  
  status: varchar("status", { length: 20 }).default("completed").notNull(), // processing, completed, failed
  createdAt: timestamp("created_at").defaultNow(),
});

// Meta廣告賬戶使用權限表 (多用戶支持)
export const metaAccountPermissions = pgTable("meta_account_permissions", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  accountId: text("account_id").notNull().references(() => metaAdAccounts.id),
  userId: varchar("user_id").notNull().references(() => users.id),
  
  // 權限控制
  role: varchar("role", { length: 20 }).notNull(), // owner, admin, viewer
  permissions: jsonb("permissions").notNull(), // 詳細權限配置
  
  // 代理商模式支持
  isAgency: boolean("is_agency").default(false).notNull(),
  agencyName: varchar("agency_name"),
  clientName: varchar("client_name"), // 客戶名稱(代理商模式)
  
  grantedBy: varchar("granted_by").references(() => users.id), // 誰授予的權限
  grantedAt: timestamp("granted_at").defaultNow(),
  expiresAt: timestamp("expires_at"), // 權限過期時間
  
  isActive: boolean("is_active").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

// Meta廣告數據同步日誌表
export const metaSyncLogs = pgTable("meta_sync_logs", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  accountId: text("account_id").notNull().references(() => metaAdAccounts.id),
  
  syncType: varchar("sync_type", { length: 20 }).notNull(), // manual, auto, scheduled
  status: varchar("status", { length: 20 }).notNull(), // pending, running, completed, failed
  
  dateRange: jsonb("date_range").notNull(),
  level: varchar("level", { length: 20 }).notNull(),
  
  // 同步結果
  recordsProcessed: integer("records_processed").default(0).notNull(),
  recordsInserted: integer("records_inserted").default(0).notNull(),
  recordsUpdated: integer("records_updated").default(0).notNull(),
  
  errorMessage: text("error_message"),
  apiCalls: integer("api_calls").default(0).notNull(), // API調用次數
  processingTime: integer("processing_time"), // 毫秒
  
  startedAt: timestamp("started_at").defaultNow(),
  completedAt: timestamp("completed_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

// Meta 廣告儀表板 Schemas
export const insertMetaAdAccountSchema = createInsertSchema(metaAdAccounts).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertMetaAdAccountType = z.infer<typeof insertMetaAdAccountSchema>;
export type SelectMetaAdAccountType = typeof metaAdAccounts.$inferSelect;

export const insertMetaAdInsightSchema = createInsertSchema(metaAdInsights).omit({
  id: true,
  syncedAt: true,
  createdAt: true,
});
export type InsertMetaAdInsightType = z.infer<typeof insertMetaAdInsightSchema>;
export type SelectMetaAdInsightType = typeof metaAdInsights.$inferSelect;

export const insertMetaDashboardConfigSchema = createInsertSchema(metaDashboardConfigs).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertMetaDashboardConfigType = z.infer<typeof insertMetaDashboardConfigSchema>;
export type SelectMetaDashboardConfigType = typeof metaDashboardConfigs.$inferSelect;

export const insertMetaAiAnalysisSchema = createInsertSchema(metaAiAnalyses).omit({
  id: true,
  createdAt: true,
});
export type InsertMetaAiAnalysisType = z.infer<typeof insertMetaAiAnalysisSchema>;
export type SelectMetaAiAnalysisType = typeof metaAiAnalyses.$inferSelect;

// 微利率計算機 - Profit Margin Calculator
export const profitMarginCalculations = pgTable("profit_margin_calculations", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: varchar("user_id").notNull().references(() => users.id),
  
  // 計算類型：company (損益計算機) 或 product (定價模擬器)
  calculationType: varchar("calculation_type", { length: 20 }).notNull(), // "company" or "product"
  
  // ===== 模組一：公司整體損益計算機 =====
  // 輸入數據
  revenue: decimal("revenue", { precision: 15, scale: 2 }), // 營業額
  fixedCosts: jsonb("fixed_costs"), // 固定成本明細 {rent, utilities, salaries, etc.}
  variableCosts: jsonb("variable_costs"), // 變動成本明細 {marketing, materials, etc.}
  totalFixedCosts: decimal("total_fixed_costs", { precision: 15, scale: 2 }), // 總固定成本
  totalVariableCosts: decimal("total_variable_costs", { precision: 15, scale: 2 }), // 總變動成本
  
  // 計算結果
  profitMargin: decimal("profit_margin", { precision: 5, scale: 2 }), // 微利率 %
  breakEvenRevenue: decimal("break_even_revenue", { precision: 15, scale: 2 }), // 損益平衡點營收
  
  // ===== 模組二：商品定價模擬器 =====
  // 策略選擇
  pricingStrategy: varchar("pricing_strategy", { length: 30 }), // "crowdfunding", "new_customer", "regular"
  strategyName: varchar("strategy_name"), // 策略中文名稱
  strategyCpaPercent: decimal("strategy_cpa_percent", { precision: 5, scale: 2 }), // 策略建議的 CPA 百分比
  
  // 產品成本
  productCost: decimal("product_cost", { precision: 10, scale: 2 }), // 產品總成本
  shippingMethod: varchar("shipping_method"), // 物流方式
  shippingCost: decimal("shipping_cost", { precision: 8, scale: 2 }), // 運費
  paymentFeePercent: decimal("payment_fee_percent", { precision: 5, scale: 2 }), // 金流手續費 %
  taxPercent: decimal("tax_percent", { precision: 5, scale: 2 }).default("5"), // 稅率 %
  
  // 定價模擬結果
  targetProfitMarginPercent: decimal("target_profit_margin_percent", { precision: 5, scale: 2 }), // 目標微利率 %
  recommendedPrice: decimal("recommended_price", { precision: 10, scale: 2 }), // 建議售價
  grossProfit: decimal("gross_profit", { precision: 10, scale: 2 }), // 毛額
  recommendedCpa: decimal("recommended_cpa", { precision: 10, scale: 2 }), // 建議 CPA 上限
  totalCost: decimal("total_cost", { precision: 10, scale: 2 }), // 總成本
  
  // 元數據
  calculationName: varchar("calculation_name"), // 計算名稱（用戶自訂）
  notes: text("notes"), // 備註
  
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Profit Margin Calculation Types
export type ProfitMarginCalculation = typeof profitMarginCalculations.$inferSelect;
export type InsertProfitMarginCalculation = typeof profitMarginCalculations.$inferInsert;

// Profit Margin Calculation Zod Schemas
export const insertProfitMarginCalculationSchema = createInsertSchema(profitMarginCalculations, {
  revenue: z.number().min(0).optional(),
  totalFixedCosts: z.number().min(0).optional(),
  totalVariableCosts: z.number().min(0).optional(),
  productCost: z.number().min(0).optional(),
  targetProfitMarginPercent: z.number().min(0).max(100).optional(),
}).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertProfitMarginCalculationType = z.infer<typeof insertProfitMarginCalculationSchema>;

// Calculator Analytics - Global statistics for profit margin calculator
export const calculatorAnalytics = pgTable("calculator_analytics", {
  id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
  completedCount: integer("completed_count").notNull().default(1024), // Start from 1024
  completionTimes: jsonb("completion_times").notNull().default([]), // Array of completion times in seconds
  updatedAt: timestamp("updated_at").defaultNow(),
});

export type CalculatorAnalytics = typeof calculatorAnalytics.$inferSelect;
export type InsertCalculatorAnalytics = typeof calculatorAnalytics.$inferInsert;

// Google Analytics Connections - Separate GA4 OAuth connections
// NOTE: Sensitive OAuth tokens are stored in secureTokenService, not in database
// Native MCP binding is separate from legacy GA website metrics and OAuth rows.
export const ga4Connections = pgTable("ga4_connections", {
  connectionId: uuid("connection_id").primaryKey().defaultRandom(),
  userId: varchar("user_id").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
  generation: integer("generation").notNull().default(0),
  status: varchar("status", { enum: ["disconnected", "active", "reauthorization_required"] })
    .notNull().default("disconnected"),
  provider: varchar("provider", { enum: ["google", "google_analytics"] }),
  credentialEnvelope: text("credential_envelope"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  check("ga4_generation_nonnegative", sql`${table.generation} >= 0`),
  check("ga4_active_material", sql`${table.status} <> 'active' OR (${table.credentialEnvelope} IS NOT NULL AND ${table.provider} IS NOT NULL)`),
]);

export const googleAnalyticsConnections = pgTable("google_analytics_connections", {
  id: varchar("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: varchar("user_id").notNull().references(() => users.id),
  googleEmail: varchar("google_email").notNull(), // GA4 account email
  googleId: varchar("google_id"), // Google user ID
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export type GoogleAnalyticsConnection = typeof googleAnalyticsConnections.$inferSelect;
export type InsertGoogleAnalyticsConnection = typeof googleAnalyticsConnections.$inferInsert;

export const insertGoogleAnalyticsConnectionSchema = createInsertSchema(googleAnalyticsConnections).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertGoogleAnalyticsConnectionType = z.infer<typeof insertGoogleAnalyticsConnectionSchema>;

// OAuth Tokens - Secure storage for OAuth tokens (encrypted)
// This replaces the in-memory secureTokenService for production persistence
export const oauthTokens = pgTable("oauth_tokens", {
  id: varchar("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: varchar("user_id").notNull().references(() => users.id),
  provider: varchar("provider", { length: 50 }).notNull(), // "google", "google_analytics", "facebook"
  accessToken: text("access_token").notNull(), // Encrypted access token
  refreshToken: text("refresh_token"), // Encrypted refresh token (optional)
  expiresAt: timestamp("expires_at"), // Token expiration time
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export type OAuthToken = typeof oauthTokens.$inferSelect;
export type InsertOAuthToken = typeof oauthTokens.$inferInsert;

export const insertOAuthTokenSchema = createInsertSchema(oauthTokens).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertOAuthTokenType = z.infer<typeof insertOAuthTokenSchema>;

export const voiceQuotas = pgTable('voice_quotas', {
  userId: varchar('user_id').primaryKey().references(() => users.id),
  grantedSeconds: integer('granted_seconds').notNull().default(300),
  billedSeconds: integer('billed_seconds').notNull().default(0),
}, t => [
  check('voice_quotas_granted_seconds_check', sql`${t.grantedSeconds} = 300`),
  check('voice_quotas_billed_seconds_check', sql`${t.billedSeconds} BETWEEN 0 AND 300`),
]);
export const voiceReservations = pgTable('voice_reservations', {
  id: uuid('id').primaryKey(), userId: varchar('user_id').notNull().references(() => voiceQuotas.userId),
  operationId: varchar('operation_id', { length: 100 }).notNull(),
  reservedSeconds: integer('reserved_seconds').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  deadline: timestamp('deadline', { withTimezone: true }).notNull(),
  settledAt: timestamp('settled_at', { withTimezone: true }),
  billedSeconds: integer('billed_seconds'), remainingSeconds: integer('remaining_seconds'),
  eventsDigest: varchar('events_digest', { length: 64 }),
}, t => [
  uniqueIndex('voice_reservations_operation_key').on(t.userId, t.operationId),
  uniqueIndex('voice_one_active_reservation_idx').on(t.userId).where(sql`${t.settledAt} IS NULL`),
  check('voice_reservations_reserved_seconds_check', sql`${t.reservedSeconds} BETWEEN 1 AND 300`),
  check('voice_reservations_deadline_check', sql`${t.deadline} = ${t.createdAt} + ${t.reservedSeconds} * interval '1 second'`),
  check('voice_reservations_settlement_check', sql`(${t.settledAt} IS NULL AND ${t.billedSeconds} IS NULL AND ${t.remainingSeconds} IS NULL AND ${t.eventsDigest} IS NULL) OR (${t.settledAt} IS NOT NULL AND ${t.billedSeconds} IS NOT NULL AND ${t.billedSeconds} BETWEEN 0 AND ${t.reservedSeconds} AND ${t.remainingSeconds} IS NOT NULL AND ${t.remainingSeconds} BETWEEN 0 AND 300 AND ${t.eventsDigest} IS NOT NULL AND ${t.eventsDigest} ~ '^[a-f0-9]{64}$')`),
]);

export const voiceLoginCodes = pgTable('voice_login_codes', {
  codeHash: varchar('code_hash', { length: 64 }).primaryKey(), stateHash: varchar('state_hash', { length: 64 }).notNull(),
  userId: varchar('user_id').notNull().references(() => users.id), audience: text('audience').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(), sessionExpiresAt: timestamp('session_expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
}, t => [index('voice_login_codes_expiry_idx').on(t.expiresAt), check('voice_login_codes_code_hash_check', sql`${t.codeHash} ~ '^[a-f0-9]{64}$'`), check('voice_login_codes_state_hash_check', sql`${t.stateHash} ~ '^[a-f0-9]{64}$'`), check('voice_login_codes_check', sql`${t.expiresAt} <= ${t.sessionExpiresAt}`)]);
export const voiceSessions = pgTable('voice_sessions', {
  tokenHash: varchar('token_hash', { length: 64 }).primaryKey(), userId: varchar('user_id').notNull().references(() => users.id),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [index('voice_sessions_expiry_idx').on(t.expiresAt), check('voice_sessions_token_hash_check', sql`${t.tokenHash} ~ '^[a-f0-9]{64}$'`)]);
