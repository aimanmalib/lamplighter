import { describe, expect, it } from 'vitest';
import { parseTirionStream } from '../src/tirion-stream.js';

const MEASURED = [
  '{"type":"stream_header","data":{"schema_version":1,"session_id":"sess_3e88b830995ddb18","provider":"anthropic","model":"claude-opus-5-5"}}',
  '{"type":"mcp_status","data":{"servers":[{"name":"sonarqube","state":"failed","error":"the server turned down its sign-in (HTTP 401)"}]}}',
  '{"type":"text_delta","data":"Looking. "}',
  '{"type":"tool_call_completed","data":{"call_id":"toolu_1","tool_name":"shell","status":"Success"}}',
  '{"type":"text_delta","data":"The installed "}',
  '{"type":"text_delta","data":"Node is 22."}',
  '{"type":"session_usage","data":{"cost":{"input_tokens":10,"output_tokens":1,"cached_input_tokens":0,"cache_write_input_tokens":0,"estimated_usd_micros":100}}}',
  '{"type":"session_usage","data":{"cost":{"input_tokens":29254,"output_tokens":75,"cached_input_tokens":14587,"cache_write_input_tokens":14661,"estimated_usd_micros":77746}}}',
  '{"type":"run_outcome","data":{"outcome":{"status":"completed"}}}',
].join('\n');

describe('parseTirionStream', () => {
  it('reads the measured lines; the last usage wins', () => {
    expect(parseTirionStream(MEASURED)).toEqual({
      sessionId: 'sess_3e88b830995ddb18',
      model: 'claude-opus-5-5',
      outcome: 'completed',
      usage: { inputTokens: 29254, outputTokens: 75, cachedInputTokens: 14587, cacheWriteInputTokens: 14661, costUsdMicros: 77746 },
      tools: { calls: 1, errors: 0 },
      mcp: { sonarqube: 'failed' },
      finalText: 'The installed Node is 22.',
      badLines: 0,
    });
  });

  it('counts non-JSON lines, ignores unknown types and counts failed tools as errors', () => {
    const text = [
      'not json',
      '[1,2]',
      '{"type":"something_new","data":{}}',
      '{"type":"toString","data":{}}',
      '{"no_type":true}',
      '{"type":"tool_call_completed","data":{"status":"Error"}}',
      '{"type":"tool_call_completed"}',
      '{"type":"mcp_status","data":{"servers":[{"name":"a","state":"ready"},"junk",{"name":"b"}]}}',
      '{"type":"mcp_status","data":{}}',
      '{"type":"stream_header","data":"x"}',
      '{"type":"stream_header","data":{"session_id":""}}',
      '{"type":"session_usage","data":{"cost":{"input_tokens":1.5}}}',
      '{"type":"run_outcome","data":{"outcome":{}}}',
      '{"type":"text_delta","data":{"not":"text"}}',
      '',
    ].join('\r\n');
    const out = parseTirionStream(text);
    expect(out.badLines).toBe(2);
    expect(out.tools).toEqual({ calls: 2, errors: 2 });
    expect(out.mcp).toEqual({ a: 'ready' });
    expect(out.sessionId).toBeUndefined();
    expect(out.outcome).toBeUndefined();
    expect(out.usage).toEqual({ inputTokens: null, outputTokens: null, cachedInputTokens: null, cacheWriteInputTokens: null, costUsdMicros: null });
    expect(out.finalText).toBe('');
  });
});
