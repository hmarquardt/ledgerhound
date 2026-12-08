/**
 * The page shell. Deliberately minimal styling for Phase 1: the goal is a working,
 * legible workflow, not a finished brand. Phase 3 replaces this with the real
 * design system.
 */

import { esc } from "./html.ts";

export interface LayoutOptions {
  readonly title: string;
  readonly merchantName: string;
  readonly network: string;
  readonly active?: string;
  readonly admin: boolean;
  readonly body: string;
}

const CSS = `
:root{--ink:#12100e;--muted:#6b645c;--line:#e2ddd6;--bg:#faf8f5;--card:#fff;
--accent:#1f5f4b;--ok:#1f6b3a;--warn:#8a5a00;--bad:#a3242a;--info:#2b4a7a}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 ui-sans-serif,-apple-system,"Segoe UI",Inter,sans-serif}
a{color:var(--accent)}
header{border-bottom:1px solid var(--line);background:#fff}
.wrap{max-width:1040px;margin:0 auto;padding:0 20px}
header .wrap{display:flex;gap:18px;align-items:center;height:56px}
.brand{font-weight:650;letter-spacing:-.01em;text-decoration:none;color:var(--ink)}
.brand small{font-weight:400;color:var(--muted)}
nav{display:flex;gap:14px;margin-left:auto;flex-wrap:wrap}
nav a{color:var(--muted);text-decoration:none;font-size:14px;padding:4px 0;border-bottom:2px solid transparent}
nav a.active,nav a:hover{color:var(--ink);border-bottom-color:var(--accent)}
main{padding:28px 0 64px}
h1{font-size:26px;margin:0 0 4px;letter-spacing:-.02em}
h2{font-size:18px;margin:28px 0 10px}
p.lede{color:var(--muted);margin:0 0 22px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px;margin-bottom:16px}
.grid{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(210px,1fr))}
.stat{background:#fff;border:1px solid var(--line);border-radius:10px;padding:14px 16px}
.stat .k{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.stat .v{font-size:22px;font-weight:600;margin-top:4px}
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{text-align:left;padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);font-weight:600}
tbody tr:hover{background:#f6f3ef}
code,.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px}
.pill{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;font-weight:600;border:1px solid}
.pill.ok{color:var(--ok);border-color:#bfdcc8;background:#eef7f1}
.pill.warn{color:var(--warn);border-color:#e8d8ae;background:#fdf6e6}
.pill.bad{color:var(--bad);border-color:#e6c2c4;background:#fcf0f0}
.pill.info{color:var(--info);border-color:#c6d3e6;background:#eff3fa}
label{display:block;font-size:13px;font-weight:600;margin:14px 0 5px}
input,select,textarea{width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff}
button{font:inherit;font-weight:600;padding:9px 16px;border-radius:8px;border:1px solid var(--accent);background:var(--accent);color:#fff;cursor:pointer}
button.secondary{background:#fff;color:var(--accent)}
.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.note{font-size:13px;color:var(--muted)}
.kv{display:grid;grid-template-columns:190px 1fr;gap:6px 16px;font-size:14px}
.kv dt{color:var(--muted)}
.kv dd{margin:0;word-break:break-all}
.banner{border-left:4px solid var(--warn);background:#fdf6e6;padding:12px 14px;border-radius:8px;margin:0 0 18px;font-size:14px}
footer{border-top:1px solid var(--line);color:var(--muted);font-size:13px;padding:16px 0}
.empty{color:var(--muted);padding:18px;text-align:center}
`;

export function layout(options: LayoutOptions): string {
  const nav = [
    ["/", "Overview"],
    ["/invoices", "Invoices"],
    ["/payments", "Payments"],
    ["/exceptions", "Exceptions"],
    ["/investigations", "Investigations"],
    ["/journal", "Journal"],
    ["/agent", "Agent"],
  ] as const;
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(options.title)} · LedgerHound</title>
<style>${CSS}</style>
</head><body>
<header><div class="wrap">
  <a class="brand" href="/">LedgerHound <small>· Elastic Banana</small></a>
  <nav>${nav
    .map(([href, label]) => `<a href="${href}"${options.active === href ? ' class="active"' : ""}>${label}</a>`)
    .join("")}${options.admin ? `<a href="/logout">Sign out</a>` : `<a href="/login">Admin</a>`}</nav>
</div></header>
<main><div class="wrap">
  <div class="note" style="margin-bottom:14px">${esc(options.merchantName)} · network: <strong>${esc(options.network)}</strong></div>
  ${options.body}
</div></main>
<footer><div class="wrap">Devnet demonstration. Amounts shown are simulated reference valuations of assets that carry no monetary value unless the network is mainnet-beta.</div></footer>
</body></html>`;
}
