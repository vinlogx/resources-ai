// Central, validated configuration. Fails fast at boot so a misconfigured deploy never
// starts serving (and never silently runs with auth disabled).
import fs from "node:fs";
import path from "node:path";

// Load .env when present (dev / servers that deploy with a .env file). Real environment
// variables always win, so container/PM2 env injection keeps working without a file.
const envFile = path.resolve(process.cwd(), ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

export type ProviderName = "openai" | "perplexity";
export const PROVIDERS: readonly ProviderName[] = ["openai", "perplexity"];

const str = (key: string, fallback = ""): string => (process.env[key] ?? fallback).trim();
const int = (key: string, fallback: number): number => {
  const raw = str(key);
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${key} must be a non-negative integer`);
  return n;
};
const provider = (key: string, fallback: string): ProviderName | null => {
  const raw = str(key, fallback).toLowerCase();
  if (!raw || raw === "none") return null;
  if (!PROVIDERS.includes(raw as ProviderName)) {
    throw new Error(`${key} must be one of: ${PROVIDERS.join(", ")}, none`);
  }
  return raw as ProviderName;
};

const isProduction = str("NODE_ENV") === "production";

// Comma-separated so tokens can be rotated without downtime (add new, roll callers, drop old).
const apiTokens = str("API_TOKENS")
  .split(",")
  .map((t) => t.trim())
  .filter(Boolean);
if (apiTokens.length === 0) throw new Error("API_TOKENS is required (comma-separated bearer tokens)");
if (apiTokens.some((t) => t.length < 32)) throw new Error("Each API_TOKENS entry must be at least 32 characters");

const trustProxyRaw = str("TRUST_PROXY");

export const config = {
  isProduction,
  port: int("PORT", 3000),
  apiTokens,
  // Hops of reverse proxy / load balancer in front of the app, so req.ip (rate limiting) is the real client
  trustProxy: trustProxyRaw === "" ? false : /^\d+$/.test(trustProxyRaw) ? Number(trustProxyRaw) : trustProxyRaw,
  corsOrigins: str("CORS_ORIGINS")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
  rateLimitPerMinute: int("RATE_LIMIT_PER_MINUTE", 300),
  maxConcurrentAIRequests: int("MAX_CONCURRENT_AI_REQUESTS", 25),
  maxMessageChars: int("MAX_MESSAGE_CHARS", 20_000),

  ai: {
    provider: provider("AI_PROVIDER", "openai") as ProviderName | null,
    fallbackProvider: provider("AI_FALLBACK_PROVIDER", "none"),
    // Per attempt. Keep primary + fallback under the callers' timeout (gen3-apis waits 120s).
    timeoutMs: int("AI_TIMEOUT_MS", 55_000),
    // Max cached responses (prompts opt in with cache_ttl). 0 disables caching.
    cacheMaxEntries: int("AI_CACHE_MAX_ENTRIES", 1000),
    promptsDir: str("PROMPTS_DIR") || path.resolve(__dirname, "../prompts"),
  },

  providers: {
    openai: {
      apiKey: str("OPENAI_API_KEY"),
      baseURL: str("OPENAI_BASE_URL") || undefined,
      model: str("OPENAI_MODEL"),
    },
    perplexity: {
      apiKey: str("PERPLEXITY_API_KEY"),
      baseURL: str("PERPLEXITY_BASE_URL") || "https://api.perplexity.ai/v1",
      // Agent API effort preset (fast | low | medium | high ...) or a model id such as openai/gpt-6-luna.
      model: str("PERPLEXITY_MODEL") || "fast",
    },
  } satisfies Record<ProviderName, { apiKey: string; baseURL?: string; model: string }>,
};

if (!config.ai.provider) throw new Error("AI_PROVIDER must be set to a provider");
if (config.ai.fallbackProvider === config.ai.provider) config.ai.fallbackProvider = null;
for (const name of [config.ai.provider, config.ai.fallbackProvider]) {
  if (!name) continue;
  const p = config.providers[name];
  if (!p.apiKey) throw new Error(`${name} is selected but its API key is not set`);
  if (!p.model) throw new Error(`${name} is selected but its model (${name.toUpperCase()}_MODEL) is not set`);
}
