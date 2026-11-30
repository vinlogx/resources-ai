import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { NextFunction, Request, Response } from "express";
import { config } from "../config";

const digest = (value: string) => createHash("sha256").update(value).digest();
// Pre-hash so every comparison is over equal-length buffers (timingSafeEqual requires it)
const tokenDigests = config.apiTokens.map(digest);

/** Bearer-token auth against API_TOKENS, compared in constant time. */
export function authGuard(req: Request, res: Response, next: NextFunction) {
  const [scheme, token] = (req.headers.authorization ?? "").split(" ");
  if (scheme?.toLowerCase() !== "bearer" || !token) {
    res.status(401).json({ status: false, message: "Missing token" });
    return;
  }
  const presented = digest(token);
  // Check every token (no early exit) so timing doesn't reveal which one matched
  let ok = false;
  for (const d of tokenDigests) ok = timingSafeEqual(presented, d) || ok;
  if (!ok) {
    res.status(403).json({ status: false, message: "Invalid token" });
    return;
  }
  next();
}

/** Request id (echoed back for support/log correlation) and a one-line access log without bodies. */
export function requestContext(req: Request, res: Response, next: NextFunction) {
  const incoming = req.get("x-request-id");
  const id = incoming && /^[\w-]{1,64}$/.test(incoming) ? incoming : randomUUID();
  res.locals.requestId = id;
  res.setHeader("X-Request-Id", id);
  const start = process.hrtime.bigint();
  res.on("finish", () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    const provider = res.getHeader("X-AI-Provider") ?? "-";
    const cache = res.getHeader("X-AI-Cache") ?? "-";
    console.log(`${req.method} ${req.originalUrl} ${res.statusCode} ${ms.toFixed(0)}ms provider=${provider} cache=${cache} id=${id}`);
  });
  next();
}

/**
 * Caps in-flight AI calls. Each one holds a socket for up to a minute and costs money, so a
 * burst (or a runaway caller loop) is shed with 503 instead of piling up until memory runs out.
 */
let inFlight = 0;
export function concurrencyLimit(req: Request, res: Response, next: NextFunction) {
  if (config.maxConcurrentAIRequests > 0 && inFlight >= config.maxConcurrentAIRequests) {
    res.setHeader("Retry-After", "5");
    res.status(503).json({ status: false, message: "Server busy, retry shortly" });
    return;
  }
  inFlight++;
  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      inFlight--;
    }
  };
  res.on("finish", release);
  res.on("close", release);
  next();
}

/** Last-resort error handler: logs the detail server-side, returns only safe fields to the client. */
export function errorHandler(err: any, req: Request, res: Response, _next: NextFunction) {
  const requestId = res.locals.requestId;
  // body-parser errors carry their own 4xx status (malformed JSON 400, too large 413)
  const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
  console.error(`[error] id=${requestId} ${req.method} ${req.originalUrl} ${status}:`, err?.message ?? err);
  if (res.headersSent) return;
  // Upstream provider messages can echo request details (e.g. masked keys), so in production
  // only our own "not configured" messages are shown; the detail is in the server log by request id.
  const expose = !config.isProduction || status === 503;
  res.status(status).json({
    status: false,
    message: status < 500 ? (err?.expose === false ? "Bad request" : err.message) : "Failed to get AI response",
    ...(expose && status >= 500 && { error: err?.message }),
    requestId,
  });
}
