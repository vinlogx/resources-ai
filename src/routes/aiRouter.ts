import { Request, Response, Router } from "express";
import { config, PROVIDERS, ProviderName } from "../config";
import { runTask } from "../ai/AIService";
import { BadRequestError } from "../ai/errors";
import { AI_TASKS } from "../ai/tasks";
import { concurrencyLimit } from "../middlewares/security";

/** Default chain from env: AI_PROVIDER, then AI_FALLBACK_PROVIDER if set. */
export const defaultChain = (): ProviderName[] =>
  [config.ai.provider, config.ai.fallbackProvider].filter((p): p is ProviderName => !!p);

/**
 * Optional `ai_provider` in the request body ("openai" | "perplexity") pins that provider for
 * the request (no fallback). Absent or empty = the env chain.
 */
function requestedProvider(body: unknown): ProviderName | undefined {
  const raw = (body as { ai_provider?: unknown } | undefined)?.ai_provider;
  if (raw === undefined || raw === null || raw === "") return undefined;
  const name = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!PROVIDERS.includes(name as ProviderName)) {
    throw new BadRequestError(`"ai_provider" must be one of: ${PROVIDERS.join(", ")}`);
  }
  return name as ProviderName;
}

/**
 * Same endpoints and response shapes for every provider, so callers only change the base URL.
 * `chain` is the ordered list of providers to try for each request. With `pinned`, the URL
 * already fixes the provider and a body `ai_provider` is ignored.
 */
export function createAIRouter(chain: () => ProviderName[], { pinned = false } = {}): Router {
  const router = Router();
  router.use(concurrencyLimit);

  for (const task of AI_TASKS) {
    router.post(`/${task.key}`, async (req: Request, res: Response) => {
      const message = req.body?.message;
      if (message === undefined || message === null || message === "") {
        throw new BadRequestError('"message" is required');
      }
      if (JSON.stringify(message).length > config.maxMessageChars) {
        throw new BadRequestError(`"message" exceeds ${config.maxMessageChars} characters`);
      }

      const override = pinned ? undefined : requestedProvider(req.body);
      const result = await runTask(task, message, override ? [override] : chain());
      res.setHeader("X-AI-Provider", result.provider);
      res.setHeader("X-AI-Cache", result.cached ? "HIT" : "MISS");
      if (result.failed.length) res.setHeader("X-AI-Fallback-From", result.failed.map((f) => f.provider).join(","));
      res.json(result.body);
    });
  }
  return router;
}
