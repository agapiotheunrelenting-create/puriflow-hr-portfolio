// A stand-in for the Anthropic Messages API, for end-to-end tests without network access.
// Start it, then run the app with ANTHROPIC_BASE_URL=http://localhost:<port> and any
// ANTHROPIC_API_KEY longer than 20 characters.
//
//   npx tsx server/test/mock-anthropic.ts 4010
//
// Behaviour:
// - structured output (output_config.format json_schema): returns a plausible instance of the schema;
// - tools present: first turn calls one tool (preferring a summary/list tool), the next turn answers in text;
// - stream: true is answered as server-sent events, like the real API;
// - keys containing "invalid" get 401, "nocredit" 400 billing, "ratelimit" 429; a prompt containing
//   "MOCK_REFUSE" gets stop_reason "refusal".
import http from "node:http";

type Json = Record<string, any>;
let calls = 0;

function resolve(schema: Json, root: Json): Json {
  if (schema?.$ref) {
    const path = String(schema.$ref).replace(/^#\//, "").split("/");
    let s: any = root;
    for (const p of path) s = s?.[p];
    return resolve(s ?? {}, root);
  }
  return schema ?? {};
}

const SAMPLE: Record<string, string> = {
  summary: "Solid, practical answers with clear priorities. Some answers stay general where a specific example was needed.",
  reasoning: "The answer covers most of the marking guide with a concrete, practical sequence of steps.",
  recommendation: "recommended",
  point: "Puts safety and the customer first",
  evidence: "\"I would stop the van, check the seals and call the customer before 10:00.\"",
  title: "Operations Supervisor",
};

// The SDK moves keywords the API doesn't enforce (enum, minimum, maxItems...) into the
// description as "{enum: [...]}"; read them back so mock answers still validate.
function hints(s: Json): Json {
  const out: Json = {};
  for (const m of String(s.description ?? "").matchAll(/\{(\w+): ([^{}]*?)\}/g)) {
    try {
      out[m[1]] = JSON.parse(m[2]);
    } catch {
      /* not JSON */
    }
  }
  return { ...out, ...s };
}

function instance(schema: Json, root: Json, key = "", depth = 0): unknown {
  const s = hints(resolve(schema, root));
  if (s.const !== undefined) return s.const;
  if (Array.isArray(s.enum)) return s.enum.find((v: unknown) => v !== null) ?? s.enum[0];
  const variants = s.anyOf ?? s.oneOf;
  if (Array.isArray(variants)) {
    const nonNull = variants.find((v: Json) => resolve(v, root).type !== "null") ?? variants[0];
    return instance(nonNull, root, key, depth);
  }
  let type = s.type;
  if (Array.isArray(type)) type = type.find((t: string) => t !== "null") ?? type[0];
  switch (type) {
    case "object": {
      const out: Json = {};
      for (const [k, v] of Object.entries<Json>(s.properties ?? {})) out[k] = instance(v, root, k, depth + 1);
      return out;
    }
    case "array": {
      if (depth > 6) return [];
      const n = Math.max(s.minItems ?? 0, Math.min(s.maxItems ?? 2, 2));
      return Array.from({ length: n }, () => instance(s.items ?? {}, root, key, depth + 1));
    }
    case "integer":
      return Math.max(s.minimum ?? 0, Math.min(s.maximum ?? 1, 1));
    case "number":
      return Math.max(s.minimum ?? 0, Math.min(s.maximum ?? 3, 3));
    case "boolean":
      return false;
    case "null":
      return null;
    case "string":
    default: {
      if (s.format === "date" || /date/i.test(key)) return "2026-10-08";
      return SAMPLE[key] ?? `Sample ${key || "text"} (mock AI)`;
    }
  }
}

function lastUserText(body: Json): string {
  const msgs: Json[] = body.messages ?? [];
  const last = msgs[msgs.length - 1];
  if (!last) return "";
  if (typeof last.content === "string") return last.content;
  return (last.content ?? []).map((c: Json) => (c.type === "text" ? c.text : "")).join(" ");
}

function hasToolResult(body: Json) {
  const msgs: Json[] = body.messages ?? [];
  const last = msgs[msgs.length - 1];
  return Array.isArray(last?.content) && last.content.some((c: Json) => c.type === "tool_result");
}

function reply(body: Json) {
  calls++;
  const usage = { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const base = { id: `msg_mock_${calls}`, type: "message", role: "assistant", model: body.model, usage, stop_sequence: null };
  const text = JSON.stringify(body.system ?? "") + lastUserText(body);
  if (text.includes("MOCK_REFUSE")) return { ...base, content: [], stop_reason: "refusal" };
  const format = body.output_config?.format;
  if (format?.type === "json_schema") {
    const out = instance(format.schema, format.schema);
    return { ...base, content: [{ type: "text", text: JSON.stringify(out) }], stop_reason: "end_turn" };
  }
  // a form too large to enforce is asked for as plain JSON, with its schema in the system prompt (CVs)
  const system = typeof body.system === "string" ? body.system : (body.system ?? []).map((b: Json) => b.text ?? "").join("\n");
  const plain = /It must match this JSON Schema exactly, with every property present:\n(\{[\s\S]*\})\s*$/.exec(system);
  if (plain) {
    const schema = JSON.parse(plain[1]!);
    return { ...base, content: [{ type: "text", text: JSON.stringify(instance(schema, schema)) }], stop_reason: "end_turn" };
  }
  const tools: Json[] = (body.tools ?? []).filter((t: Json) => t.input_schema);
  if (tools.length && !hasToolResult(body)) {
    const pick = tools.find((t) => /summary|dashboard|pipeline/.test(t.name)) ?? tools[0];
    const input = instance(pick.input_schema, pick.input_schema);
    return {
      ...base,
      content: [
        { type: "text", text: "Let me check." },
        { type: "tool_use", id: `toolu_mock_${calls}`, name: pick.name, input },
      ],
      stop_reason: "tool_use",
    };
  }
  return {
    ...base,
    content: [{ type: "text", text: "Here is what I found (mock answer). **3 candidates** need action today. [Open the pipeline](/pipeline)" }],
    stop_reason: "end_turn",
  };
}

function sse(res: http.ServerResponse, msg: Json) {
  const send = (event: string, data: Json) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  send("message_start", { message: { ...msg, content: [], stop_reason: null, usage: { ...msg.usage, output_tokens: 1 } } });
  msg.content.forEach((block: Json, index: number) => {
    if (block.type === "text") {
      send("content_block_start", { index, content_block: { type: "text", text: "" } });
      for (const part of block.text.match(/.{1,24}/gs) ?? []) send("content_block_delta", { index, delta: { type: "text_delta", text: part } });
    } else {
      send("content_block_start", { index, content_block: { ...block, input: {} } });
      send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
    }
    send("content_block_stop", { index });
  });
  send("message_delta", { delta: { stop_reason: msg.stop_reason, stop_sequence: null }, usage: { output_tokens: msg.usage.output_tokens } });
  send("message_stop", {});
  res.end();
}

function error(res: http.ServerResponse, status: number, type: string, message: string) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ type: "error", error: { type, message } }));
}

export function startMockAnthropic(port: number) {
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const key = String(req.headers["x-api-key"] ?? "");
      if (!req.url?.startsWith("/v1/messages")) return error(res, 404, "not_found_error", "Not found");
      if (key.includes("invalid")) return error(res, 401, "authentication_error", "invalid x-api-key");
      if (key.includes("nocredit")) return error(res, 400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API.");
      if (key.includes("ratelimit")) return error(res, 429, "rate_limit_error", "Rate limited");
      let body: Json;
      try {
        body = JSON.parse(raw || "{}");
      } catch {
        return error(res, 400, "invalid_request_error", "Bad JSON");
      }
      if (body.temperature !== undefined) return error(res, 400, "invalid_request_error", "temperature is not supported on this model");
      const msg = reply(body);
      if (body.stream) return sse(res, msg);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(msg));
    });
  });
  server.listen(port);
  return server;
}

if (process.argv[1] && /mock-anthropic\.(ts|js)$/.test(process.argv[1])) {
  const port = Number(process.argv[2] ?? 4010);
  startMockAnthropic(port);
  console.log(`Mock Anthropic API on http://localhost:${port}`);
}
