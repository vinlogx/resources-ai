// Prompts are owned by this repo (version-controlled, reviewed in PRs), not stored at a vendor.
// That is what makes provider swaps and vendor deprecations a config change instead of a rewrite.
//
// File format: prompts/<task>.md, optional front matter, then the system prompt.
//   ---
//   response: json_object   # json_object: enforce a top-level JSON object (where the provider supports it)
//                           # json: parse JSON if returned (use for top-level arrays)   text: return as-is
//   web_search: true        # let the model search the web (OpenAI tool; Perplexity always searches)
//   search_context: low     # OpenAI search depth: low | medium (default) | high. low = much faster
//   reasoning: low          # OpenAI reasoning effort: none | low | medium | high (lower = faster)
//   timeout_ms: 100000      # slow tasks (heavy web research): one long attempt instead of AI_TIMEOUT_MS + retry
//   cache_ttl: 7d           # reuse answers for identical input: 7d | 24h | 30m | <seconds>. Omit = no cache
//   temperature: 0.2        # only for non-reasoning models
//   openai_model: ...       # per-task override of OPENAI_MODEL
//   perplexity_model: ...   # per-task override of PERPLEXITY_MODEL
//   ---
//   You are ...
import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../config";
import { parseTtl } from "./cache";
import { NotConfiguredError } from "./errors";

export type ResponseFormat = "json_object" | "json" | "text";
export type ReasoningEffort = "none" | "low" | "medium" | "high";

export interface PromptDefinition {
  system: string;
  response: ResponseFormat;
  webSearch: boolean;
  searchContext?: "low" | "medium" | "high";
  reasoning?: ReasoningEffort;
  timeoutMs?: number;
  cacheTtlMs?: number;
  temperature?: number;
  models: Record<string, string | undefined>;
}

const RESPONSE_FORMATS: ResponseFormat[] = ["json_object", "json", "text"];
const EFFORTS: ReasoningEffort[] = ["none", "low", "medium", "high"];

const cache = new Map<string, Promise<PromptDefinition>>();
const PLACEHOLDER = "PASTE_PROMPT_HERE";

function parse(task: string, raw: string): PromptDefinition {
  let body = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw; // strip BOM
  const meta: Record<string, string> = {};
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(body);
  if (fm) {
    body = body.slice(fm[0].length);
    for (const line of fm[1].split(/\r?\n/)) {
      const m = /^\s*([\w-]+)\s*:\s*(.*?)\s*(#.*)?$/.exec(line);
      if (m) meta[m[1].toLowerCase()] = m[2];
    }
  }
  // <!-- notes --> are for maintainers only and never sent to the model
  const system = body.replace(/<!--[\s\S]*?-->/g, "").trim();
  if (!system || system.includes(PLACEHOLDER)) {
    throw new NotConfiguredError(`Prompt for "${task}" has not been added yet (prompts/${task}.md)`);
  }
  const temperature = meta.temperature ? Number(meta.temperature) : undefined;
  const response = (meta.response || "json") as ResponseFormat;
  if (!RESPONSE_FORMATS.includes(response)) {
    throw new NotConfiguredError(`prompts/${task}.md: response must be one of ${RESPONSE_FORMATS.join(", ")}`);
  }
  const reasoning = meta.reasoning as ReasoningEffort | undefined;
  if (reasoning && !EFFORTS.includes(reasoning)) {
    throw new NotConfiguredError(`prompts/${task}.md: reasoning must be one of ${EFFORTS.join(", ")}`);
  }
  return {
    system,
    response,
    webSearch: meta.web_search === "true",
    searchContext: ["low", "medium", "high"].includes(meta.search_context)
      ? (meta.search_context as PromptDefinition["searchContext"])
      : undefined,
    reasoning,
    timeoutMs: Number(meta.timeout_ms) > 0 ? Number(meta.timeout_ms) : undefined,
    cacheTtlMs: parseTtl(meta.cache_ttl),
    temperature: Number.isFinite(temperature) ? temperature : undefined,
    models: { openai: meta.openai_model || undefined, perplexity: meta.perplexity_model || undefined },
  };
}

export function loadPrompt(task: string): Promise<PromptDefinition> {
  // Cached in production; re-read in dev so prompt edits apply without a restart
  if (config.isProduction && cache.has(task)) return cache.get(task)!;
  const file = path.join(config.ai.promptsDir, `${task}.md`);
  const pending = fs.readFile(file, "utf8").then(
    (raw) => parse(task, raw),
    (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") throw new NotConfiguredError(`No prompt file for "${task}" (prompts/${task}.md)`);
      throw err;
    },
  );
  if (config.isProduction) {
    cache.set(task, pending);
    pending.catch(() => cache.delete(task)); // don't cache a failure
  }
  return pending;
}
