// Providers receive the repo-owned prompt inline on every request. Nothing vendor-hosted is
// referenced (no assistants, threads or stored prompt ids), so vendor feature retirements and
// provider swaps are configuration, not code.
//   - OpenAI:     Responses API (its primary API) with `instructions` + optional web_search tool
//   - Perplexity: Agent API (Open Responses compatible), an effort preset such as "fast" (web search included)
import OpenAI from "openai";
import { config, ProviderName } from "../config";
import { NotConfiguredError, ProviderError } from "./errors";
import { PromptDefinition } from "./prompts";

export interface CompletionResult {
  provider: ProviderName;
  model: string;
  text: string;
}

/** Perplexity Agent API presets, usable in PERPLEXITY_MODEL / perplexity_model in place of a model id */
const PERPLEXITY_EFFORTS = ["fast", "low", "medium", "high", "xhigh", "ultra"];

type Caller = (client: OpenAI, model: string, prompt: PromptDefinition, system: string, input: string, reqOpts: OpenAI.RequestOptions) => Promise<string>;

const callers: Record<ProviderName, Caller> = {
  async openai(client, model, prompt, system, input, reqOpts) {
    // OpenAI rejects JSON mode together with web search; those prompts get JSON from their
    // instructions instead (and the parser tolerates code fences).
    const jsonMode = prompt.response === "json_object" && !prompt.webSearch;
    const response = await client.responses.create(
      {
        model,
        instructions: system,
        // JSON mode requires "json" in the input messages (instructions don't count)
        input: [
          ...(jsonMode ? [{ role: "developer" as const, content: "Respond with a single valid JSON object." }] : []),
          { role: "user" as const, content: input },
        ],
        // Requests carry vehicle data (VINs); don't retain it at OpenAI beyond processing
        store: false,
        ...(prompt.webSearch && {
          tools: [
            {
              type: "web_search" as const,
              ...(prompt.searchContext && { search_context_size: prompt.searchContext }),
            },
          ],
        }),
        ...(prompt.reasoning && { reasoning: { effort: prompt.reasoning } }),
        ...(prompt.temperature !== undefined && { temperature: prompt.temperature }),
        ...(jsonMode && { text: { format: { type: "json_object" as const } } }),
      },
      reqOpts,
    );
    if (response.status === "incomplete") {
      throw new ProviderError("openai", `incomplete response (${response.incomplete_details?.reason ?? "unknown"})`);
    }
    return response.output_text ?? "";
  },

  async perplexity(client, model, prompt, system, input, reqOpts) {
    // Agent API (Open Responses compatible). Sonar Chat Completions was retired on 2026-09-27.
    // An effort preset (fast/low/...) bundles model + web search; a direct model needs the tool.
    // Retired Sonar names (sonar, sonar-pro) map to "fast", Perplexity's own migration default
    const target = /^sonar/i.test(model) ? "fast" : model;
    const body = {
      ...(PERPLEXITY_EFFORTS.includes(target) ? { effort: target } : { model: target, tools: [{ type: "web_search" }] }),
      instructions: system,
      input,
      ...(prompt.temperature !== undefined && { temperature: prompt.temperature }),
    };
    const response = await client.responses.create(body as unknown as OpenAI.Responses.ResponseCreateParamsNonStreaming, reqOpts);
    if (response.status === "incomplete" || response.status === "failed") {
      throw new ProviderError("perplexity", `${response.status} response`);
    }
    // Reasoning models may prefix a <think> block
    return (response.output_text ?? "").replace(/<think>[\s\S]*?<\/think>/gi, "");
  },
};

const clients = new Map<ProviderName, OpenAI>();
function client(name: ProviderName): OpenAI {
  let c = clients.get(name);
  if (!c) {
    const { apiKey, baseURL } = config.providers[name];
    if (!apiKey) throw new NotConfiguredError(`Provider "${name}" has no API key configured`);
    // Retries are handled by the fallback chain; SDK default (2 retries, 10 min timeout) would
    // blow through the caller's deadline before a fallback could run.
    c = new OpenAI({ apiKey, baseURL, timeout: config.ai.timeoutMs, maxRetries: 1 });
    clients.set(name, c);
  }
  return c;
}

export async function complete(
  name: ProviderName,
  prompt: PromptDefinition,
  userContent: string,
  opts: { maxRetries?: number } = {},
): Promise<CompletionResult> {
  const model = prompt.models[name] || config.providers[name].model;
  if (!model) throw new NotConfiguredError(`Provider "${name}" has no model configured`);

  // A prompt with its own timeout_ms is a known-slow task: one long attempt, no retry
  const reqOpts: OpenAI.RequestOptions = prompt.timeoutMs
    ? { timeout: prompt.timeoutMs, maxRetries: 0 }
    : opts.maxRetries !== undefined
      ? { maxRetries: opts.maxRetries }
      : {};

  try {
    const text = (await callers[name](client(name), model, prompt, prompt.system, userContent, reqOpts)).trim();
    if (!text) throw new ProviderError(name, "empty response");
    return { provider: name, model, text };
  } catch (err) {
    if (err instanceof ProviderError || err instanceof NotConfiguredError) throw err;
    const status = err instanceof OpenAI.APIError ? ` (HTTP ${err.status ?? "n/a"})` : "";
    throw new ProviderError(name, `${(err as Error).message}${status}`, { cause: err });
  }
}
