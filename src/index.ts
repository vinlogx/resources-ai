import http from "node:http";
import express, { Request, Response } from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { config } from "./config";
import { authGuard, errorHandler, requestContext } from "./middlewares/security";
import { createAIRouter, defaultChain } from "./routes/aiRouter";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", config.trustProxy);

app.use(requestContext);
// JSON-only API: strict security headers, and never cache AI responses in shared caches
app.use(helmet());
app.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});
// Server-to-server API: CORS stays off unless browser origins are explicitly allow-listed
if (config.corsOrigins.length) {
  app.use(cors({ origin: config.corsOrigins, maxAge: 86400 }));
}
if (config.rateLimitPerMinute > 0) {
  app.use(rateLimit({ windowMs: 60_000, limit: config.rateLimitPerMinute, standardHeaders: "draft-8", legacyHeaders: false }));
}
app.use(express.json({ limit: "256kb" }));

// Unauthenticated liveness check for the load balancer / PM2
app.get("/", (_req: Request, res: Response) => {
  res.send("All Good here.");
});

app.use(authGuard);
// v1: original contract used by gen3-apis, now provider-agnostic (env-selected + fallback,
// or the body's `ai_provider` when given)
app.use("/v1", createAIRouter(defaultChain));
// v2: same contract; /v2/<provider>/... pins one provider (no fallback) for testing or side-by-side use
app.use("/v2/openai", createAIRouter(() => ["openai"], { pinned: true }));
app.use("/v2/perplexity", createAIRouter(() => ["perplexity"], { pinned: true }));
app.use("/v2", createAIRouter(defaultChain));

app.use((_req: Request, res: Response) => {
  res.status(404).json({ status: false, message: "Not found" });
});
app.use(errorHandler);

const server = http.createServer(app);
// Must exceed the load balancer's idle timeout (ALB default 60s) to avoid intermittent 502s
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
// Safety net only: provider timeouts (AI_TIMEOUT_MS / per-prompt timeout_ms) end requests first
server.requestTimeout = 300_000;

server.listen(config.port, "0.0.0.0", () => {
  const chain = defaultChain().join(" -> ");
  console.log(`[server]: running on port ${config.port} (${config.isProduction ? "production" : "development"}), AI: ${chain}`);
});

process.on("unhandledRejection", (reason) => console.error("[unhandledRejection]", reason));

let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, draining requests...`);
  // AI calls can take close to a minute; give them time in prod, restart fast in dev
  setTimeout(() => process.exit(1), config.isProduction ? config.ai.timeoutMs + 5_000 : 2_000).unref();
  server.close(() => process.exit(0));
  server.closeIdleConnections();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
