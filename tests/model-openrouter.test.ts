/**
 * OpenRouter client normalisation.
 *
 * The wire format is not something LedgerHound gets to assume: providers differ in how
 * they report cost, and an advertised capability may not be honoured. These tests use
 * recorded response shapes (not live calls) to pin how the client behaves with a
 * tool-call reply, a cost-reporting reply, a cost-silent reply, a malformed body, an HTTP
 * error and a timeout.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { OpenRouterProvider, estimateCostMicros } from "../src/agent/model/openrouter.ts";

interface Captured {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown>;
}

function stubFetch(reply: { status?: number; body: string; throws?: Error }, capture: Captured[] = []): typeof fetch {
  return (async (url: string | URL, init?: RequestInit) => {
    capture.push({
      url: String(url),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    });
    if (reply.throws) throw reply.throws;
    return new Response(reply.body, { status: reply.status ?? 200 });
  }) as unknown as typeof fetch;
}

const request = {
  messages: [
    { role: "system" as const, content: "system" },
    { role: "user" as const, content: "case" },
  ],
  tools: [{ name: "find_candidate_invoices", description: "list candidates", parameters: { type: "object" } }],
  responseSchema: { name: "ledgerhound_finding", schema: { type: "object" } },
};

test("a tool-call reply is normalised with ids, names, arguments and reported cost", async () => {
  const capture: Captured[] = [];
  const provider = new OpenRouterProvider({
    apiKey: "sk-or-v1-test-key-not-real",
    model: "google/gemini-2.0-flash-001",
    fetchImpl: stubFetch(
      {
        body: JSON.stringify({
          model: "google/gemini-2.0-flash-001",
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                content: null,
                tool_calls: [
                  {
                    id: "call_1",
                    type: "function",
                    function: { name: "find_candidate_invoices", arguments: '{"paymentId":"pay:1"}' },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 412, completion_tokens: 33, cost: 0.0000412 },
        }),
      },
      capture,
    ),
  });

  const response = await provider.complete(request);
  assert.equal(response.ok, true);
  assert.equal(response.provider, "openrouter");
  assert.equal(response.model, "google/gemini-2.0-flash-001");
  assert.equal(response.toolCalls.length, 1);
  assert.equal(response.toolCalls[0]!.name, "find_candidate_invoices");
  assert.equal(response.toolCalls[0]!.argumentsJson, '{"paymentId":"pay:1"}');
  assert.equal(response.usage.costReported, true);
  assert.equal(response.usage.costMicros, 41, "0.0000412 USD is 41 micro-USD after rounding");
  assert.equal(response.usage.promptTokens, 412);

  const body = capture[0]!.body;
  assert.equal(body.tool_choice, "auto");
  assert.deepEqual(body.usage, { include: true });
  assert.deepEqual((body.response_format as { type: string }).type, "json_schema");
  assert.equal(capture[0]!.url, "https://openrouter.ai/api/v1/chat/completions");
  assert.match(capture[0]!.headers.authorization ?? "", /^Bearer sk-/);
});

test("a cost-silent provider yields an estimated cost that is marked as an estimate", async () => {
  const provider = new OpenRouterProvider({
    apiKey: "sk-or-v1-test-key-not-real",
    model: "openai/gpt-4o-mini",
    fetchImpl: stubFetch({
      body: JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: '{"summary":"..."}' } }],
        usage: { prompt_tokens: 1000, completion_tokens: 500 },
      }),
    }),
  });

  const response = await provider.complete(request);
  assert.equal(response.ok, true);
  assert.equal(response.usage.costReported, false, "an unreported cost is never presented as measured");
  // 1000 * 0.15/M + 500 * 0.60/M = 150 + 300 micro-USD
  assert.equal(response.usage.costMicros, 450);
  assert.equal(estimateCostMicros("openai/gpt-4o-mini", 1000, 500), 450);
  assert.ok(estimateCostMicros("unknown/model", 1_000_000, 0) >= 1_000_000);
});

test("an HTTP error and a malformed body fail cleanly without throwing", async () => {
  const failed = new OpenRouterProvider({
    apiKey: "sk-or-v1-test-key-not-real",
    model: "google/gemini-2.0-flash-001",
    fetchImpl: stubFetch({ status: 503, body: JSON.stringify({ error: { message: "provider overloaded" } }) }),
  });
  const failedResponse = await failed.complete(request);
  assert.equal(failedResponse.ok, false);
  assert.equal(failedResponse.errorCode, "http_error");
  assert.match(failedResponse.error ?? "", /provider overloaded/);

  const rateLimited = new OpenRouterProvider({
    apiKey: "sk-or-v1-test-key-not-real",
    model: "google/gemini-2.0-flash-001",
    fetchImpl: stubFetch({ status: 429, body: JSON.stringify({ error: { message: "slow down" } }) }),
  });
  assert.equal((await rateLimited.complete(request)).errorCode, "rate_limited");

  const malformed = new OpenRouterProvider({
    apiKey: "sk-or-v1-test-key-not-real",
    model: "google/gemini-2.0-flash-001",
    fetchImpl: stubFetch({ body: "<html>gateway</html>" }),
  });
  assert.equal((await malformed.complete(request)).errorCode, "malformed_response");

  const noChoices = new OpenRouterProvider({
    apiKey: "sk-or-v1-test-key-not-real",
    model: "google/gemini-2.0-flash-001",
    fetchImpl: stubFetch({ body: JSON.stringify({ choices: [] }) }),
  });
  assert.equal((await noChoices.complete(request)).errorCode, "malformed_response");
});

test("a timeout is reported as a timeout, and a missing key makes no request at all", async () => {
  let called = 0;
  const timeoutProvider = new OpenRouterProvider({
    apiKey: "sk-or-v1-test-key-not-real",
    model: "google/gemini-2.0-flash-001",
    timeoutMs: 5,
    fetchImpl: (async () => {
      called += 1;
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    }) as unknown as typeof fetch,
  });
  const timeout = await timeoutProvider.complete(request);
  assert.equal(timeout.ok, false);
  assert.equal(timeout.errorCode, "timeout");
  assert.equal(called, 1);

  let unconfiguredCalled = false;
  const unconfigured = new OpenRouterProvider({
    apiKey: null,
    model: "google/gemini-2.0-flash-001",
    fetchImpl: (async () => {
      unconfiguredCalled = true;
      return new Response("{}");
    }) as unknown as typeof fetch,
  });
  const skipped = await unconfigured.complete(request);
  assert.equal(skipped.ok, false);
  assert.equal(skipped.errorCode, "not_configured");
  assert.equal(unconfiguredCalled, false, "no credential means no request");
  assert.equal(unconfigured.configured, false);
});

test("malformed tool-call entries are dropped rather than trusted", async () => {
  const provider = new OpenRouterProvider({
    apiKey: "sk-or-v1-test-key-not-real",
    model: "google/gemini-2.0-flash-001",
    fetchImpl: stubFetch({
      body: JSON.stringify({
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              content: null,
              tool_calls: [
                { id: "ok", type: "function", function: { name: "get_invoice", arguments: '{"invoiceId":"inv:1"}' } },
                { id: "noname", type: "function", function: { arguments: "{}" } },
                { id: "noargs", type: "function", function: { name: "get_customer" } },
              ],
            },
          },
        ],
      }),
    }),
  });
  const response = await provider.complete(request);
  assert.equal(response.toolCalls.length, 2);
  assert.equal(response.toolCalls[1]!.name, "get_customer");
  assert.equal(response.toolCalls[1]!.argumentsJson, "{}", "absent arguments become an empty object, not a crash");
});
