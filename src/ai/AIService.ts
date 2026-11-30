import { createHash } from "node:crypto";
import { ProviderName } from "../config";
import { cached } from "./cache";
import { NotConfiguredError, ProviderError } from "./errors";
import { loadPrompt, PromptDefinition } from "./prompts";
import { complete } from "./providers";
import { AITask } from "./tasks";

export interface TaskResult {
  provider: ProviderName;
  model: string;
  /** Fallback providers that were tried and failed before this one answered */
  failed: { provider: ProviderName; error: string }[];
  /** Served from the response cache (prompt has cache_ttl) */
  cached: boolean;
  body: Record<string, unknown>;
}

const CITATION = /\[\d+\](?:\[\d+\])*/g;

/** Removes Perplexity's inline citation markers ("text[1][2]") from every string in a value. */
function stripCitations(value: unknown): unknown {
  if (typeof value === "string") return value.replace(CITATION, "");
  if (Array.isArray(value)) return value.map(stripCitations);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, stripCitations(v)]));
  }
  return value;
}

/** JSON when the model returned JSON (fenced or not), otherwise the text, matching the original v1 behaviour. */
function parseOutput(text: string): unknown {
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  const candidate = fenced ? fenced[1] : text;
  try {
    return JSON.parse(candidate);
  } catch {
    return text;
  }
}

function shape(task: AITask, text: string, provider: ProviderName): Record<string, unknown> {
  if (task.shape === "reply") return { reply: provider === "perplexity" ? text.replace(CITATION, "") : text };
  let data = parseOutput(text);
  if (provider === "perplexity") data = stripCitations(data);
  if (task.shape === "guidance" && data && typeof data === "object" && "reply" in data) {
    const reply = (data as { reply: unknown }).reply;
    data = typeof reply === "string" ? parseOutput(reply) : reply;
  }
  return { status: true, data };
}

/**
 * Runs a task against providers in order, falling back to the next one when a provider fails
 * or isn't configured. Only the last provider in the chain gets SDK-level retries; earlier ones
 * fail fast so the fallback still answers inside the caller's timeout.
 */
export async function runTask(task: AITask, message: unknown, chain: ProviderName[]): Promise<TaskResult> {
  const prompt = await loadPrompt(task.key);
  const userContent = JSON.stringify(message);
  // Prompt text and settings are part of the key, so editing a prompt never serves stale answers
  const key = createHash("sha256")
    .update(JSON.stringify([task.key, chain, prompt, userContent]))
    .digest("hex");
  const { value, hit } = await cached(key, prompt.cacheTtlMs, () => callChain(task, prompt, userContent, chain));
  return { ...value, cached: hit };
}

async function callChain(task: AITask, prompt: PromptDefinition, userContent: string, chain: ProviderName[]): Promise<TaskResult> {
  const failed: TaskResult["failed"] = [];

  for (let i = 0; i < chain.length; i++) {
    const provider = chain[i];
    const isLast = i === chain.length - 1;
    try {
      const result = await complete(provider, prompt, userContent, { maxRetries: isLast ? undefined : 0 });
      return { provider, model: result.model, failed, cached: false, body: shape(task, result.text, provider) };
    } catch (err) {
      if (!(err instanceof ProviderError || err instanceof NotConfiguredError) || isLast) {
        if (failed.length && err instanceof Error) err.message += ` (after: ${failed.map((f) => f.error).join("; ")})`;
        throw err;
      }
      failed.push({ provider, error: (err as Error).message });
      console.warn(`[ai] ${task.key}: ${provider} failed, falling back to ${chain[i + 1]}: ${(err as Error).message}`);
    }
  }
  throw new NotConfiguredError("No AI provider configured");
}
