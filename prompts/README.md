# Prompts

The system prompts for every AI endpoint live here, in the repo, and are reviewed like code.
Every provider (OpenAI, Perplexity, or any future OpenAI-compatible one) gets the same prompt
through the plain Chat Completions API. Nothing is stored at a vendor, so vendor features
being retired (Assistants API: Aug 2026, stored Prompt objects: Nov 2026) no longer require code changes.

One file per endpoint, named after the URL segment:

| File                 | Endpoint                  | Was (OpenAI env)                                |
| -------------------- | ------------------------- | ----------------------------------------------- |
| `summary.md`         | `POST /v1/summary`        | `DIAGNOSTIC_PROMPT_ID`                          |
| `parts.md`           | `POST /v1/parts`          | `OPENAI_PART_ASSISTANT_ID` (Assistant)          |
| `maintenance.md`     | `POST /v1/maintenance`    | `MAINTAINANCE_PROMPT_ID`                        |
| `guidance.md`        | `POST /v1/guidance`       | `GUIDANCE_PROMPT_ID`                            |
| `inspection.md`      | `POST /v1/inspection`     | `INSPECTIONS_PROMPT_ID`                         |
| `drivecycle.md`      | `POST /v1/drivecycle`     | `DRIVE_CYCLE_PROMPT_ID`                         |
| `partlookup.md`      | `POST /v1/partlookup`     | `PART_LOOKUP_PROMPT_ID`                         |
| `advisor.md`         | `POST /v1/advisor`        | `ADVISOR_ASSISTANT_ID` (Assistant)              |
| `dtcDefinition.md`   | `POST /v1/dtcDefinition`  | `DTC_PROMPT_ID`                                 |
| `dtcLookup.md`       | `POST /v1/dtcLookup`      | `DTC_LOOKUP_PROMPT_ID`                          |

An endpoint whose file is missing answers `503` (or falls back to the next provider, which will
also need the file, so in practice: add the file).

## File format

```markdown
---
response: json_object     # json_object: enforce one JSON object (OpenAI JSON mode)
                          # json: parse JSON if returned (use for top-level arrays)
                          # text: return as-is (markdown tables, prose)
web_search: true          # live web research (OpenAI web_search tool; Perplexity always searches)
                          # note: OpenAI can't combine this with JSON mode, so the prompt itself
                          # must insist on JSON-only output
search_context: low       # OpenAI search depth: low | medium | high
reasoning: none           # OpenAI reasoning effort: none | low | medium | high
                          # none is the biggest speed lever for web-search prompts (2-4x faster)
timeout_ms: 45000         # known-slow prompt: one attempt with this timeout, no retry
cache_ttl: 7d             # reuse the answer for identical input (7d | 24h | 30m | seconds); omit = no cache
temperature: 0.2          # optional; only for non-reasoning models
openai_model: gpt-...     # optional per-endpoint override of OPENAI_MODEL
perplexity_model: low     # optional per-endpoint override of PERPLEXITY_MODEL (effort preset or model id)
---
You are an automotive diagnostic assistant...
(paste the full instructions from the OpenAI dashboard, including the JSON output format)
```

Tips for Perplexity: it searches the web and adds `[1]` citation markers (stripped automatically),
and it has no strict JSON mode, so spell out the exact JSON shape in the prompt and say
"Return only the JSON object, no prose, no markdown".

In development, edits apply on the next request. In production, restart the process.
