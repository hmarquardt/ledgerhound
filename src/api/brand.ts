/**
 * Brand assets, as inline SVG.
 *
 * WHY INLINE: the app ships no image pipeline. A logo that is a few hundred bytes of SVG is
 * always crisp, costs no request, cannot 404, and can be recoloured by CSS. The same shapes are
 * used for the favicon (as a data URI, so it renders even when /public is unreachable) and for
 * the committed brand files in `public/`.
 *
 * The mark: a hound's head in profile inside a rounded tile — two upright ears for alertness, a
 * level gaze, and a single amber eye, which is the one place the attention colour appears in the
 * brand. Nothing about it is a coin, a chart or a robot.
 */

export interface MarkOptions {
  readonly size?: number;
  /** Tile fill. `none` renders the hound alone, for use on an existing surface. */
  readonly tile?: string;
  readonly hound?: string;
  readonly eye?: string;
  readonly title?: string;
}

/** The compact brand mark (tile + hound). Safe down to 20px. */
/** The hound tile's contents, so it can be embedded in another SVG at any scale. */
export function brandMarkInner(tile = "#16402F", hound = "#F3EFE6", eye = "#C98A2B"): string {
  return `<rect width="40" height="40" rx="9" fill="${tile}"/>
<path d="M13.4 12.6 9.2 5.6 18.4 9.4Z" fill="${hound}"/>
<path d="M22.8 9.4 32 5.6 27.8 12.6Z" fill="${hound}"/>
<path d="M13.6 13.2c0-1.9 1.5-3.4 3.4-3.4h6.6c1.3 0 2.5.7 3.1 1.9l3.4 6.4c.5 1 .3 2.1-.5 2.8l-3.1 2.6v2.4c0 1.6-1.3 2.9-2.9 2.9h-8.6c-2 0-3.6-1.6-3.6-3.6z" fill="${hound}"/>
<circle cx="19" cy="16.6" r="2" fill="${eye}"/>
<path d="M28.4 19.6l3.4 1.5-3.1 1.9z" fill="${tile === "none" ? "#16402F" : tile}" opacity=".55"/>`;
}

export function brandMark(options: MarkOptions = {}): string {
  const size = options.size ?? 28;
  const tile = options.tile ?? "#16402F";
  const hound = options.hound ?? "#F3EFE6";
  const eye = options.eye ?? "#C98A2B";
  const label = options.title ?? "LedgerHound";
  const inner = tile === "none" ? brandMarkInner(tile, hound, eye).replace(/<rect[^/]*\/>/, "") : brandMarkInner(tile, hound, eye);
  return `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 40 40" role="img" aria-label="${label}" xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;
}

/**
 * The favicon: the same mark, standalone, with no CSS dependency. Returned as a data URI so the
 * document has a favicon even if static assets are not configured on a deployment.
 */
export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" rx="9" fill="#16402F"/><path d="M13.4 12.6 9.2 5.6 18.4 9.4Z" fill="#F3EFE6"/><path d="M22.8 9.4 32 5.6 27.8 12.6Z" fill="#F3EFE6"/><path d="M13.6 13.2c0-1.9 1.5-3.4 3.4-3.4h6.6c1.3 0 2.5.7 3.1 1.9l3.4 6.4c.5 1 .3 2.1-.5 2.8l-3.1 2.6v2.4c0 1.6-1.3 2.9-2.9 2.9h-8.6c-2 0-3.6-1.6-3.6-3.6z" fill="#F3EFE6"/><circle cx="19" cy="16.6" r="2" fill="#C98A2B"/><path d="M28.4 19.6l3.4 1.5-3.1 1.9z" fill="#16402F" opacity=".55"/></svg>`;

/**
 * The favicon as a data URI, fully percent-encoded.
 *
 * WHY FULLY ENCODED: an SVG cannot be dropped into an HTML attribute verbatim. Raw `<`, `>`,
 * a quote and spaces are accepted only by lenient parsers, and the portfolio validator rejects
 * them (WPS-01) because a quote or angle bracket can terminate the attribute early. The decoded
 * SVG stays well under the 1024-byte ceiling (516 bytes); the encoding costs a few hundred bytes
 * on the wire and removes a whole class of parsing ambiguity.
 */
export const FAVICON_DATA_URI = `data:image/svg+xml,${encodeURIComponent(FAVICON_SVG)}`;

/** Full lockup: mark + wordmark + descriptor, for the landing page and OG artwork. */
export function logoLockup(options: { size?: number; dark?: boolean } = {}): string {
  const size = options.size ?? 34;
  const ink = options.dark ? "#F7F4EE" : "#1B1A17";
  const soft = options.dark ? "#BFD3C6" : "#6E6862";
  return `<span class="brand" style="gap:12px">
${brandMark({ size, title: "LedgerHound" })}
<span style="display:flex;flex-direction:column;line-height:1.15">
  <span style="font-weight:680;letter-spacing:-.02em;font-size:${Math.round(size * 0.62)}px;color:${ink}">LedgerHound</span>
  <span style="font-size:${Math.round(size * 0.36)}px;color:${soft};font-weight:500;letter-spacing:.02em">accounts receivable</span>
</span>
</span>`;
}

/**
 * A small, honest diagram of who does what. Used on the landing page and committed as
 * `public/architecture.svg`. Deliberately four boxes and three arrows: the separation of duties
 * is the product, so the picture should not need a legend.
 */
export function architectureDiagram(): string {
  const box = (x: number, y: number, w: number, title: string, sub: string, fill: string, stroke: string, ink: string, sub2 = ""): string =>
    `<g><rect x="${x}" y="${y}" width="${w}" height="66" rx="12" fill="${fill}" stroke="${stroke}" stroke-width="1.2"/>
     <text x="${x + 15}" y="${y + 28}" font-family="ui-sans-serif,system-ui,sans-serif" font-size="14.5" font-weight="680" fill="${ink}">${title}</text>
     <text x="${x + 15}" y="${y + 48}" font-family="ui-sans-serif,system-ui,sans-serif" font-size="12" fill="${ink}" opacity=".76">${sub}</text>
     ${sub2 ? `<text x="${x + 15}" y="${y + 61}" font-family="ui-sans-serif,system-ui,sans-serif" font-size="11" fill="${ink}" opacity=".58">${sub2}</text>` : ""}</g>`;
  const arrow = (d: string, dashed = false): string =>
    `<path d="${d}" stroke="#7E9A8B" stroke-width="1.7" fill="none" stroke-linecap="round"${dashed ? ' stroke-dasharray="5 4"' : ""} marker-end="url(#arrowhead)"/>`;
  const label = (cx: number, y: number, text: string): string =>
    `<text x="${cx}" y="${y}" text-anchor="middle" font-family="ui-sans-serif,system-ui,sans-serif" font-size="11.5" font-weight="500" fill="#5D5852">${text}</text>`;
  return `<svg viewBox="0 0 780 214" width="100%" role="img" aria-label="Solana supplies payment evidence and CoinGecko supplies market valuation; the deterministic engine reconciles and the investigator explains; the merchant decides." xmlns="http://www.w3.org/2000/svg">
  <defs><marker id="arrowhead" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse"><path d="M0 1 L9 5 L0 9z" fill="#7E9A8B"/></marker></defs>
  ${box(8, 16, 170, "Solana", "payment evidence", "#EDF6F0", "#CDE7D8", "#16402F")}
  ${box(8, 114, 170, "CoinGecko", "market valuation", "#FDF6E6", "#EBD9AC", "#6B4708")}
  ${box(302, 16, 214, "Deterministic engine", "integer money · policy", "#FFFFFF", "#D3CBBB", "#1B1A17")}
  ${box(302, 114, 214, "Autonomous investigator", "gathers, explains", "#FFFFFF", "#CDE7D8", "#16402F")}
  ${box(596, 65, 176, "You", "one decision, when needed", "#16402F", "#16402F", "#F7F4EE")}
  ${arrow("M182 49 L297 49")}
  ${arrow("M182 147 L297 147", true)}
  ${label(240, 38, "verified transfers")}
  ${label(240, 136, "historical prices")}
  ${arrow("M520 49 C558 49 558 86 591 86")}
  ${arrow("M520 147 C558 147 558 110 591 110")}
  <text x="8" y="204" font-family="ui-sans-serif,system-ui,sans-serif" font-size="11.5" fill="#6E6862">LedgerHound never holds, moves or signs anything: the merchant decides, and the engine writes it down.</text>
</svg>`;
}
