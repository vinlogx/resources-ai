import { Request, Response, Router } from "express";
import { config, ProviderName } from "../config";
import { runTask } from "../ai/AIService";
import { BadRequestError } from "../ai/errors";
import { AI_TASKS } from "../ai/tasks";
import { concurrencyLimit } from "../middlewares/security";

/** Default chain from env: AI_PROVIDER, then AI_FALLBACK_PROVIDER if set. */
export const defaultChain = (): ProviderName[] =>
  [config.ai.provider, config.ai.fallbackProvider].filter((p): p is ProviderName => !!p);

/**
 * Same endpoints and response shapes for every provider, so callers only change the base URL.
 * `chain` is the ordered list of providers to try for each request.
 */
export function createAIRouter(chain: () => ProviderName[]): Router {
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

      const result = await runTask(task, message, chain());
      res.setHeader("X-AI-Provider", result.provider);
      res.setHeader("X-AI-Cache", result.cached ? "HIT" : "MISS");
      if (result.failed.length) res.setHeader("X-AI-Fallback-From", result.failed.map((f) => f.provider).join(","));
      res.json(result.body);
    });
  }
  return router;
}
