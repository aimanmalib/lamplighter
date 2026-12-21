import { integerField, isRecord, parseJson, recordField, stringField, type JsonRecord } from './json.js';

export interface TirionUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  costUsdMicros: number | null;
}

export interface TirionStream {
  sessionId?: string;
  model?: string;
  outcome?: string;
  usage?: TirionUsage;
  tools: { calls: number; errors: number };
  /** MCP server name → state, from the last `mcp_status` line. */
  mcp: Record<string, string>;
  /** Text the agent wrote after its last tool call. */
  finalText: string;
  badLines: number;
}

type Handler = (data: unknown, out: TirionStream) => void;

function usageFrom(cost: JsonRecord): TirionUsage {
  return {
    inputTokens: integerField(cost, 'input_tokens') ?? null,
    outputTokens: integerField(cost, 'output_tokens') ?? null,
    cachedInputTokens: integerField(cost, 'cached_input_tokens') ?? null,
    cacheWriteInputTokens: integerField(cost, 'cache_write_input_tokens') ?? null,
    costUsdMicros: integerField(cost, 'estimated_usd_micros') ?? null,
  };
}

const HANDLERS: Record<string, Handler> = {
  stream_header(data, out) {
    if (!isRecord(data)) return;
    const sessionId = stringField(data, 'session_id');
    const model = stringField(data, 'model');
    if (sessionId !== undefined && sessionId !== '') out.sessionId = sessionId;
    if (model !== undefined) out.model = model;
  },
  mcp_status(data, out) {
    const servers = isRecord(data) ? data.servers : undefined;
    if (!Array.isArray(servers)) return;
    for (const server of servers) {
      if (!isRecord(server)) continue;
      const name = stringField(server, 'name');
      const state = stringField(server, 'state');
      if (name !== undefined && state !== undefined) out.mcp[name] = state;
    }
  },
  tool_call_completed(data, out) {
    out.tools.calls += 1;
    if (!isRecord(data) || data.status !== 'Success') out.tools.errors += 1;
    out.finalText = '';
  },
  text_delta(data, out) {
    if (typeof data === 'string') out.finalText += data;
  },
  session_usage(data, out) {
    const cost = isRecord(data) ? recordField(data, 'cost') : undefined;
    if (cost !== undefined) out.usage = usageFrom(cost);
  },
  run_outcome(data, out) {
    const outcome = isRecord(data) ? recordField(data, 'outcome') : undefined;
    const status = outcome === undefined ? undefined : stringField(outcome, 'status');
    if (status !== undefined) out.outcome = status;
  },
};

/** Reads Tirion's `--format jsonl` output. Unknown line types are ignored; lines that are not JSON are counted. */
export function parseTirionStream(text: string): TirionStream {
  const out: TirionStream = { tools: { calls: 0, errors: 0 }, mcp: {}, finalText: '', badLines: 0 };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    const parsed = parseJson(line);
    if (!isRecord(parsed)) {
      out.badLines += 1;
      continue;
    }
    const type = stringField(parsed, 'type');
    const handler = type === undefined ? undefined : HANDLERS[type];
    if (handler !== undefined && Object.hasOwn(HANDLERS, type!)) handler(parsed.data, out);
  }
  return out;
}
