import { describe, expect, it } from 'vitest';
import { modelListPrice } from '@future-agi/omega-core';
import { AgentAnswerError, askAgent, contentText, listCostUsdMicros, parseAnswer } from '../src/llm.js';

const KEY = 'fake-key-for-tests-5551';
const MODEL = 'anthropic:claude-opus-5-5';
const SCHEMA = { type: 'object', properties: { decision: { type: 'string' } }, required: ['decision'] };

interface Seen {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function headersOf(init: RequestInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  new Headers(init?.headers).forEach((value, name) => {
    out[name] = value;
  });
  return out;
}

function sse(events: Record<string, unknown>[]): string {
  return events.map((e) => `event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}

/** A fake `fetch` that answers like the Anthropic Messages API, streamed or not, with `text`. */
function anthropic(text: string, usage: Record<string, number> = { input_tokens: 1000, output_tokens: 200 }, status = 200) {
  const seen: Seen[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    seen.push({ url: String(url), headers: headersOf(init), body });
    if (status !== 200) {
      return new Response(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: `bad key ${KEY}` } }), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    }
    const model = typeof body.model === 'string' ? body.model : 'claude';
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model, stop_reason: 'end_turn', stop_sequence: null };
    if (body.stream === true) {
      const events = [
        { type: 'message_start', message: { ...message, content: [], stop_reason: null, usage: { ...usage, output_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: usage.output_tokens } },
        { type: 'message_stop' },
      ];
      return new Response(sse(events), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return new Response(JSON.stringify({ ...message, content: [{ type: 'text', text }], usage }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof globalThis.fetch;
  return { fetch, seen };
}

function ask(fetch: typeof globalThis.fetch, model = MODEL) {
  return askAgent({ id: 'planner', name: 'Planner', instructions: 'Answer in JSON.', model, input: '{"rule":"x"}', schema: SCHEMA, apiKey: KEY, fetch });
}

describe('askAgent', () => {
  it('asks one Anthropic call and returns the JSON object, its usage and its list cost', async () => {
    const { fetch, seen } = anthropic('{"decision":"brief","brief":"Remove it."}');
    const answer = await ask(fetch);
    expect(answer.value).toEqual({ decision: 'brief', brief: 'Remove it.' });
    expect(answer.usage).toEqual({ inputTokens: 1000, outputTokens: 200 });
    const price = modelListPrice(MODEL)!;
    expect(answer.costUsdMicros).toBe(Math.round(1000 * price.inputPerMillionUsd + 200 * price.outputPerMillionUsd));
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toMatch(/\/v1\/messages$/);
    expect(seen[0]!.headers['x-api-key']).toBe(KEY);
    expect(JSON.stringify(seen[0]!.body)).toContain('{\\"rule\\":\\"x\\"}');
    expect(seen[0]!.body.tools ?? []).toEqual([]);
  });

  it('accepts an answer in a code fence', async () => {
    const { fetch } = anthropic('```json\n{"decision":"skip"}\n```');
    expect((await ask(fetch)).value).toEqual({ decision: 'skip' });
  });

  it('throws when the answer is not a JSON object', async () => {
    for (const text of ['not json', '[1,2]', '"text"', 'null']) {
      const { fetch } = anthropic(text);
      await expect(ask(fetch)).rejects.toThrow(AgentAnswerError);
    }
  });

  it('reports an unknown price as null', async () => {
    const { fetch } = anthropic('{"decision":"skip"}');
    const answer = await ask(fetch, 'anthropic:claude-not-a-real-model-0');
    expect(answer.costUsdMicros).toBeNull();
  });

  it('never puts the key in an error', async () => {
    const { fetch } = anthropic('{}', undefined, 401);
    const error = (await ask(fetch).catch((e: unknown) => e)) as Error;
    expect(error).toBeInstanceOf(AgentAnswerError);
    expect(error.message).not.toContain(KEY);
    expect(String(error.stack)).not.toContain(KEY);
  });
});

describe('helpers', () => {
  it('reads string and text-part content', () => {
    expect(contentText('{"a":1}')).toBe('{"a":1}');
    expect(contentText([{ type: 'text', text: '{"a":' }, { type: 'text', text: '1}' }])).toBe('{"a":1}');
    expect(parseAnswer(contentText([{ type: 'text', text: '{"a":1}' }]))).toEqual({ a: 1 });
  });

  it('prices cache reads and writes at their own rates', () => {
    const price = modelListPrice(MODEL)!;
    const usage = { inputTokens: 1000, outputTokens: 10, cacheReadInputTokens: 600, cacheWriteInputTokens: 300 };
    const expected =
      100 * price.inputPerMillionUsd +
      600 * (price.cacheReadPerMillionUsd ?? price.inputPerMillionUsd) +
      300 * (price.cacheWritePerMillionUsd ?? price.inputPerMillionUsd) +
      10 * price.outputPerMillionUsd;
    expect(listCostUsdMicros(MODEL, usage)).toBe(Math.round(expected));
    expect(listCostUsdMicros('anthropic:claude-not-a-real-model-0', usage)).toBeNull();
    expect(listCostUsdMicros(MODEL, undefined)).toBe(0);
  });
});
