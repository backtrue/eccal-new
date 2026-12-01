import express, { type Express } from "express";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { GA4_OPERATIONS, GA4_ORIGIN, Ga4Error, ga4DeadlineSchema, ga4QuerySchema } from "./ga4Contracts";
import type { createGa4ReadService } from "./ga4ReadService";
import { loadGa4Runtime } from "./ga4Runtime";
import { createGa4ConnectionUrl } from "./ga4ConnectionTicket";

export type Ga4RouteDependencies = {
  getCallerToken: () => string | undefined;
  getUser: (userId: string) => Promise<{id?: unknown} | null | undefined>;
  getMembership: (userId: string) => Promise<{user_id?: unknown} | null | undefined>;
  load: () => Promise<ReturnType<typeof createGa4ReadService>>;
  issueConnectionUrl?: (userId: string) => string;
};
const requestSchema = z.object({
  userId: z.string().min(1).max(256), deadline: ga4DeadlineSchema,
}).strict();
export function createGa4Router(d: Ga4RouteDependencies) {
  const router = express.Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store"); res.setHeader("Referrer-Policy", "no-referrer"); next();
  });
  router.use((req, res, next) => {
    const expected = d.getCallerToken(), match = /^Bearer ([^\s\u0000-\u001f\u007f]+)$/.exec(req.get("authorization") ?? "");
    delete req.headers.authorization;
    if (!expected || expected.length < 32 || !match || !timingSafeEqual(
      createHash("sha256").update(match[1]).digest(), createHash("sha256").update(expected).digest())) {
      res.status(401).json({success: false, error: "GA4_CALLER_REJECTED", retryable: false}); return;
    }
    if (!req.is("application/json")) {
      res.status(400).json({success: false, error: "GA4_INVALID_REQUEST", retryable: false}); return;
    }
    next();
  });
  router.use(express.json({limit: "64kb", strict: true}));
  for (const operation of ["begin-connection", "connection-status", ...GA4_OPERATIONS]) {
    router.post(`/${operation}`, async (req, res) => {
      try {
        const stateOperation = operation === "begin-connection" || operation === "connection-status";
        const body = stateOperation ? requestSchema.parse(req.body) : ga4QuerySchema.parse(req.body);
        const [user, membership] = await Promise.all([d.getUser(body.userId), d.getMembership(body.userId)]);
        if (user?.id !== body.userId || membership?.user_id !== body.userId) {
          throw new Ga4Error("GA4_CONNECTION_REJECTED", 404);
        }
        const service = await d.load();
        if (stateOperation) {
          const status = await service.status(body.userId, body.deadline);
          res.json(operation === "begin-connection" ? {
            ...status, connectionUrl: status.status === "active" ? null :
              (d.issueConnectionUrl ?? (id => createGa4ConnectionUrl(id, process.env.TOKEN_ENCRYPTION_KEY)))(body.userId),
          } : status);
        } else {
          res.json(await service.read(operation as typeof GA4_OPERATIONS[number], ga4QuerySchema.parse(body)));
        }
      } catch (e) {
        if (e instanceof Ga4Error) res.status(e.status).json({success:false,error:e.code,retryable:e.retryable});
        else res.status(e instanceof z.ZodError ? 400 : 503).json({
          success: false, error: e instanceof z.ZodError ? "GA4_INVALID_REQUEST" : "GA4_UNAVAILABLE", retryable: false,
        });
      }
    });
  }
  router.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(400).json({success:false,error:"GA4_INVALID_REQUEST",retryable:false});
  });
  router.use((_req, res) => { res.status(404).json({success:false,error:"GA4_ROUTE_NOT_FOUND",retryable:false}); });
  return router;
}

export function setupGa4Routes(app: Express) {
  app.use("/api/ga4/internal", createGa4Router({
    getCallerToken: () => process.env.THINKWITHBLACK_GA4_SERVICE_TOKEN,
    getUser: async id => { const {storage} = await import("./storage"); return storage.getUser(id); },
    getMembership: async id => { const {getMcpMembershipSnapshot} = await import("./mcpAuthService"); return getMcpMembershipSnapshot(id); },
    load: loadGa4Runtime,
  }));
}
