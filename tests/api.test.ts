// End-to-end: boots the real server against a local mock of the OpenAI-compatible
// Chat Completions API (stands in for both OpenAI and Perplexity). No real keys or spend.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const TOKEN = "t".repeat(40);
const APP_PORT = 39187;
const base = `http://127.0.0.1:${APP_PORT}`;

// Behaviour of each mock provider, switchable per test
const mockState: Record<string, { fail: boolean; reply: string; calls: any[] }> = {
  openai: { fail: false, reply: '{"ok":"openai"}', calls: [] },
  perplexity: { fail: false, reply: '<think>hmm</think>```json\n{"ok":"pplx[1][2]","list":["a[3]"]}\n```', calls: [] },
};

let mock: http.Server;
let app: ChildProcess;
let promptsDir: string;

before(async () => {
  mock = http.createServer((req, res) => {
    const provider = req.url!.startsWith("/openai") ? "openai" : "perplexity";
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const state = mockState[provider];
      state.calls.push(JSON.parse(body));
      res.setHeader("content-type", "application/json");
      if (state.fail) {
        res.statusCode = 500;
        return res.end(JSON.stringify({ error: { message: "upstream down" } }));
      }
      if (req.url!.endsWith("/responses")) {
        return res.end(
          JSON.stringify({
            id: "r",
            object: "response",
            status: "completed",
            output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: state.reply, annotations: [] }] }],
          }),
        );
      }
      res.end(
        JSON.stringify({
          id: "x",
          object: "chat.completion",
          created: 0,
          model: "m",
          choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: state.reply } }],
        }),
      );
    });
  });
  await new Promise<void>((r) => mock.listen(0, "127.0.0.1", r));
  const mockUrl = `http://127.0.0.1:${(mock.address() as any).port}`;

  promptsDir = fs.mkdtempSync(path.join(os.tmpdir(), "prompts-"));
  fs.writeFileSync(path.join(promptsDir, "summary.md"), "---\nresponse: json_object\nreasoning: low\ntemperature: 0.1\n---\nReturn JSON.");
  fs.writeFileSync(path.join(promptsDir, "advisor.md"), "---\nresponse: text\n---\nYou advise.");
  fs.writeFileSync(path.join(promptsDir, "dtcLookup.md"), "---\nresponse: json_object\nweb_search: true\n---\nResearch and return JSON.");
  fs.writeFileSync(path.join(promptsDir, "maintenance.md"), "---\nresponse: json\ncache_ttl: 1h\n---\nReturn JSON.");
  fs.writeFileSync(path.join(promptsDir, "guidance.md"), "<!-- maintainer note -->\nReturn JSON.");
  fs.writeFileSync(path.join(promptsDir, "parts.md"), "---\nresponse: text\n---\nPASTE_PROMPT_HERE");

  app = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: path.resolve(__dirname, ".."),
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      NODE_ENV: "production",
      PORT: String(APP_PORT),
      API_TOKENS: `${TOKEN},${"u".repeat(40)}`,
      AI_PROVIDER: "openai",
      AI_FALLBACK_PROVIDER: "perplexity",
      OPENAI_API_KEY: "k",
      OPENAI_MODEL: "test-model",
      OPENAI_BASE_URL: `${mockUrl}/openai`,
      PERPLEXITY_API_KEY: "k",
      PERPLEXITY_BASE_URL: `${mockUrl}/pplx`,
      PROMPTS_DIR: promptsDir,
      AI_TIMEOUT_MS: "5000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 15_000);
    app.stdout!.on("data", (d) => String(d).includes("[server]") && (clearTimeout(t), resolve()));
    app.stderr!.on("data", (d) => process.stderr.write(d));
  });
});

after(() => {
  app?.kill();
  mock?.close();
  fs.rmSync(promptsDir, { recursive: true, force: true });
});

const post = (p: string, body: unknown, token: string | null = TOKEN) =>
  fetch(base + p, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  });

const reset = () => {
  for (const s of Object.values(mockState)) {
    s.fail = false;
    s.calls = [];
  }
};

test("health check is public", async () => {
  const res = await fetch(base + "/");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-powered-by"), null);
});

test("auth: missing token 401, wrong token 403, rotated second token accepted", async () => {
  assert.equal((await post("/v1/summary", { message: "x" }, null)).status, 401);
  assert.equal((await post("/v1/summary", { message: "x" }, "wrong")).status, 403);
  // unknown routes are behind auth too
  assert.equal((await post("/nope", {}, "wrong")).status, 403);
  reset();
  assert.equal((await post("/v1/summary", { message: "x" }, "u".repeat(40))).status, 200);
});

test("v1 keeps the original response shape and sends repo prompt as system message", async () => {
  reset();
  const res = await post("/v1/summary", { message: { vin: "123" } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: true, data: { ok: "openai" } });
  assert.equal(res.headers.get("x-ai-provider"), "openai");
  const call = mockState.openai.calls[0];
  assert.equal(call.model, "test-model");
  assert.equal(call.temperature, 0.1);
  assert.deepEqual(call.text, { format: { type: "json_object" } });
  assert.deepEqual(call.reasoning, { effort: "low" });
  assert.equal(call.store, false, "vehicle data must not be retained at OpenAI");
  assert.equal(call.instructions, "Return JSON.");
  assert.match(call.input[0].content, /json/i, "JSON mode needs json in the input messages");
  assert.deepEqual(call.input[1], { role: "user", content: JSON.stringify({ vin: "123" }) });
});

test("falls back to perplexity when openai fails; cleans think block, fences and citations", async () => {
  reset();
  mockState.openai.fail = true;
  const res = await post("/v1/summary", { message: "x" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-ai-provider"), "perplexity");
  assert.equal(res.headers.get("x-ai-fallback-from"), "openai");
  assert.deepEqual(await res.json(), { status: true, data: { ok: "pplx", list: ["a"] } });
  assert.equal(mockState.openai.calls.length, 1, "primary must not retry before falling back");
  // Perplexity Agent API: effort preset (PERPLEXITY_MODEL unset -> fast), prompt as instructions
  const call = mockState.perplexity.calls[0];
  assert.equal(call.effort, "fast");
  assert.equal(call.model, undefined);
  assert.equal(call.instructions, "Return JSON.");
  assert.equal(call.input, JSON.stringify("x"));
  assert.equal(call.text, undefined);
});

test("/v2/perplexity pins the provider; /v2/openai does not fall back", async () => {
  reset();
  const res = await post("/v2/perplexity/summary", { message: "x" });
  assert.equal(res.headers.get("x-ai-provider"), "perplexity");
  assert.equal(mockState.openai.calls.length, 0);

  reset();
  mockState.openai.fail = true;
  const failed = await post("/v2/openai/summary", { message: "x" });
  assert.equal(failed.status, 502);
  const body = await failed.json();
  assert.equal(body.status, false);
  assert.equal(body.error, undefined, "provider detail must not leak in production");
  assert.ok(body.requestId);
  assert.equal(mockState.perplexity.calls.length, 0);
});

test("body ai_provider picks the provider for the request, without fallback", async () => {
  reset();
  const res = await post("/v1/summary", { message: "x", ai_provider: "Perplexity" });
  assert.equal(res.headers.get("x-ai-provider"), "perplexity");
  assert.equal(mockState.openai.calls.length, 0);

  reset();
  mockState.openai.fail = true;
  const failed = await post("/v1/summary", { message: "x", ai_provider: "openai" });
  assert.equal(failed.status, 502);
  assert.equal(mockState.perplexity.calls.length, 0);

  reset();
  const fallback = await post("/v1/summary", { message: "x", ai_provider: "" });
  assert.equal(fallback.headers.get("x-ai-provider"), "openai", "empty ai_provider uses the env chain");

  const bad = await post("/v1/summary", { message: "x", ai_provider: "gemini" });
  assert.equal(bad.status, 400);

  reset();
  const pinned = await post("/v2/openai/summary", { message: "x", ai_provider: "perplexity" });
  assert.equal(pinned.headers.get("x-ai-provider"), "openai", "provider in the URL wins");
});

test("text endpoints return { reply }", async () => {
  reset();
  mockState.openai.reply = "plain advice";
  const res = await post("/v1/advisor", { message: "x" });
  assert.deepEqual(await res.json(), { reply: "plain advice" });
  assert.equal(mockState.openai.calls[0].text, undefined);
  assert.equal(mockState.openai.calls[0].tools, undefined);
  mockState.openai.reply = '{"ok":"openai"}';
});

test("web search prompts skip JSON mode (OpenAI rejects the combination)", async () => {
  reset();
  await post("/v1/dtcLookup", { message: "x" });
  const call = mockState.openai.calls[0];
  assert.deepEqual(call.tools, [{ type: "web_search" }]);
  assert.equal(call.text, undefined);
});

test("cache_ttl: identical requests are served from cache, different input is not", async () => {
  reset();
  const a = await post("/v1/maintenance", { message: { year: 2015 } });
  assert.equal(a.headers.get("x-ai-cache"), "MISS");
  const b = await post("/v1/maintenance", { message: { year: 2015 } });
  assert.equal(b.headers.get("x-ai-cache"), "HIT");
  assert.deepEqual(await b.json(), await a.json());
  const c = await post("/v1/maintenance", { message: { year: 2016 } });
  assert.equal(c.headers.get("x-ai-cache"), "MISS");
  assert.equal(mockState.openai.calls.length, 2, "only cache misses reach the provider");
  // Prompts without cache_ttl are never cached
  await post("/v1/summary", { message: "same" });
  const s2 = await post("/v1/summary", { message: "same" });
  assert.equal(s2.headers.get("x-ai-cache"), "MISS");
});

test("guidance unwraps a { reply } wrapper", async () => {
  reset();
  mockState.openai.reply = JSON.stringify({ reply: JSON.stringify({ steps: [1, 2] }) });
  const res = await post("/v1/guidance", { message: "x" });
  assert.deepEqual(await res.json(), { status: true, data: { steps: [1, 2] } });
  assert.equal(mockState.openai.calls[0].instructions, "Return JSON.", "maintainer notes are stripped");
  mockState.openai.reply = '{"ok":"openai"}';
});

test("input validation: missing message 400, malformed JSON 400, oversize 413, missing prompt 503", async () => {
  assert.equal((await post("/v1/summary", {})).status, 400);
  const bad = await fetch(base + "/v1/summary", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: "{not json",
  });
  assert.equal(bad.status, 400);
  assert.equal((await post("/v1/summary", { message: "x".repeat(300_000) })).status, 413);
  assert.equal((await post("/v1/summary", { message: "x".repeat(25_000) })).status, 400);
  const missing = await post("/v1/inspection", { message: "x" });
  assert.equal(missing.status, 503);
  const placeholder = await post("/v1/parts", { message: "x" });
  assert.equal(placeholder.status, 503);
});
