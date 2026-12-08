/**
 * Development-only JSON-RPC forwarding proxy.
 *
 * WHY THIS EXISTS: the public Devnet endpoint (api.devnet.solana.com) returns
 * HTTP 403 "Your IP or provider is blocked from this endpoint" to Cloudflare Worker
 * egress. That is a property of the endpoint, not of LedgerHound, and it is recorded
 * in docs/SOURCE_REGISTRY.md.
 *
 * In production a merchant configures a dedicated RPC endpoint (Helius, QuickNode,
 * Triton, or their own validator) via SOLANA_RPC_URL. For local development this
 * proxy lets the Worker under workerd reach Devnet from this machine.
 *
 * It does not fabricate, cache or transform anything: every request and response is
 * forwarded verbatim, and every byte still comes from Devnet.
 *
 *   node tools/devnet-sim/rpc-proxy.ts [--port 8899] [--upstream https://api.devnet.solana.com]
 */

import { createServer } from "node:http";

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

const port = Number(arg("port", "8899"));
const upstream = arg("upstream", "https://api.devnet.solana.com");

const server = createServer((req, res) => {
  if (req.method !== "POST") {
    res.writeHead(405, { "content-type": "text/plain" });
    res.end("JSON-RPC proxy accepts POST only");
    return;
  }
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    const started = Date.now();
    fetch(upstream, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body,
    })
      .then(async (response) => {
        const text = await response.text();
        let method = "?";
        try {
          method = (JSON.parse(body.toString()) as { method?: string }).method ?? "?";
        } catch {
          /* not json */
        }
        console.log(`${response.status} ${method} ${Date.now() - started}ms`);
        res.writeHead(response.status, { "content-type": "application/json" });
        res.end(text);
      })
      .catch((error: unknown) => {
        console.log(`ERR ${error instanceof Error ? error.message : String(error)}`);
        res.writeHead(502, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "upstream failed" }));
      });
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`dev RPC proxy listening on http://127.0.0.1:${port} -> ${upstream}`);
});
