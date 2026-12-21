import {
  createProviderFromModel,
  modelListPrice,
  runAgent,
  type JsonObject as OmegaJsonObject,
  type ModelUsage,
  type RunOutput,
} from '@future-agi/omega-core';
import type { JsonObject } from './journal.js';
import { isRecord, parseJson } from './json.js';
import { redact } from './secrets.js';

export interface AskAgentInput {
  id: string;
  name: string;
  instructions: string;
  /** `vendor:model`, for example `anthropic:claude-opus-5-5`. */
  model: string;
  /** The user turn; usually JSON text. */
  input: string;
  /** JSON Schema of the answer object. */
  schema: JsonObject;
  apiKey: string;
  fetch?: typeof globalThis.fetch;
}

export interface AgentUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface AgentAnswer {
  value: JsonObject;
  usage: AgentUsage;
  /** List price of the call in millionths of a USD; `null` when Omega carries no price for the model. */
  costUsdMicros: number | null;
}

export type AskAgent = (input: Omit<AskAgentInput, 'apiKey' | 'fetch'>) => Promise<AgentAnswer>;

/** A model answer that is not one JSON object. The message never holds the answer or a key. */
export class AgentAnswerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentAnswerError';
  }
}

/** The text of a run's `content`: the string itself, or its text parts joined. */
export function contentText(content: RunOutput['content']): string {
  if (typeof content === 'string') return content;
  const parts: string[] = [];
  for (const part of content) {
    if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') parts.push(part.text);
  }
  return parts.join('');
}

const FENCE = '```';

/**
 * Removes one surrounding Markdown code fence, if the model added one: when the first line starts with three
 * backticks and the last line is three backticks, both lines go.
 */
function unfence(text: string): string {
  const trimmed = text.trim();
  const lines = trimmed.split('\n');
  if (lines.length < 2 || !lines[0]!.startsWith(FENCE) || lines.at(-1)!.trim() !== FENCE) return trimmed;
  return lines.slice(1, -1).join('\n');
}

/** The answer as a JSON object; anything else throws. */
export function parseAnswer(text: string): JsonObject {
  const value = parseJson(unfence(text));
  if (!isRecord(value)) throw new AgentAnswerError('the agent did not answer with a JSON object');
  return value as JsonObject;
}

function tokens(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Cost at Omega's list price. Cache reads and writes are part of `inputTokens` and move to their own rates when
 * the price sets them; reasoning tokens are charged as output.
 */
export function listCostUsdMicros(model: string, usage: ModelUsage | undefined): number | null {
  const price = modelListPrice(model);
  if (price === undefined) return null;
  const input = tokens(usage?.inputTokens);
  const read = Math.min(tokens(usage?.cacheReadInputTokens), input);
  const write = Math.min(tokens(usage?.cacheWriteInputTokens), input - read);
  const plain = input - read - write;
  const output = tokens(usage?.outputTokens) + tokens(usage?.reasoningTokens);
  // Tokens times a price per million tokens is a price in millionths of a USD.
  const micros =
    plain * price.inputPerMillionUsd +
    read * (price.cacheReadPerMillionUsd ?? price.inputPerMillionUsd) +
    write * (price.cacheWritePerMillionUsd ?? price.inputPerMillionUsd) +
    output * price.outputPerMillionUsd;
  return Math.round(micros);
}

/** Asks one Omega agent without tools for one JSON object. Errors never carry the key. */
export async function askAgent(input: AskAgentInput): Promise<AgentAnswer> {
  const { id, name, instructions, model, schema, apiKey } = input;
  let output: RunOutput;
  try {
    const provider = createProviderFromModel(model, {
      apiKey,
      providerDefaults: false,
      ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
    });
    output = await runAgent(
      { id, name, instructions, model, tools: [], output: schema as OmegaJsonObject },
      input.input,
      { providers: [provider] },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new AgentAnswerError(`the ${name} call failed: ${redact(message, [apiKey])}`);
  }
  const value = parseAnswer(contentText(output.content));
  const usage = { inputTokens: tokens(output.usage?.inputTokens), outputTokens: tokens(output.usage?.outputTokens) };
  return { value, usage, costUsdMicros: listCostUsdMicros(model, output.usage) };
}
