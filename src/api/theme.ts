/**
 * The design system, as one stylesheet.
 *
 * WHY A SINGLE INLINE STYLESHEET: this is a Worker-rendered interface with no bundler and no
 * external font or CSS request. Inlining one string keeps every page a single document with no
 * render-blocking round trips, and keeps the dependency list at one package.
 *
 * The palette is deliberate and stated so it does not drift: deep forest green for the brand,
 * warm ivory for surfaces, restrained amber for anything needing attention. No gradients, no
 * glow, no decorative animation — this should read as small-business accounting software, not
 * as a trading terminal.
 */

export const THEME_CSS = `
:root{
  /* Brand */
  --forest-900:#0F2E22; --forest-800:#16402F; --forest-700:#1B4D38;
  --forest-600:#2D6A4F; --forest-500:#40916C; --forest-200:#CDE7D8; --forest-050:#EDF6F0;
  /* Warm neutrals */
  --ivory:#FAF7F0; --ivory-deep:#F2ECE1; --surface:#FFFFFF; --line:#E4DED2; --line-strong:#D3CBBB;
  /* Ink */
  --ink:#1B1A17; --ink-soft:#3D3A34; --muted:#6E6862;
  /* Signals */
  --amber-700:#8A5A00; --amber-500:#B7791F; --amber-050:#FDF6E6; --amber-line:#EBD9AC;
  --danger-700:#8C2F31; --danger-050:#FBEFEF; --danger-line:#E7C5C6;
  --ok-700:#1E5A3A; --ok-050:#EDF6F0; --ok-line:#BFDCC8;
  --info-700:#274A6E; --info-050:#EDF2F8; --info-line:#C6D3E6;
  --radius-sm:8px; --radius:12px; --radius-lg:18px;
  --shadow-sm:0 1px 2px rgba(27,26,23,.06);
  --shadow:0 1px 3px rgba(27,26,23,.07),0 8px 24px -16px rgba(27,26,23,.28);
  --sans:ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,Helvetica,Arial,sans-serif;
  --serif:"Iowan Old Style","Palatino Linotype",Palatino,Georgia,"Times New Roman",serif;
  --mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace;
  --wrap:1120px;
}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--ivory);color:var(--ink);font:16px/1.6 var(--sans);-webkit-font-smoothing:antialiased}
img,svg{max-width:100%}
a{color:var(--forest-600);text-underline-offset:2px}
a:hover{color:var(--forest-700)}
:focus-visible{outline:3px solid var(--forest-500);outline-offset:2px;border-radius:4px}
.skip{position:absolute;left:-9999px}
.skip:focus{left:12px;top:12px;z-index:50;background:var(--surface);padding:10px 14px;border-radius:var(--radius-sm);border:1px solid var(--line)}

/* --- shell --- */
.wrap{max-width:var(--wrap);margin:0 auto;padding:0 22px}
header.site{background:var(--surface);border-bottom:1px solid var(--line);position:sticky;top:0;z-index:20}
header.site .wrap{display:flex;align-items:center;gap:20px;min-height:64px}
.brand{display:inline-flex;align-items:center;gap:10px;text-decoration:none;color:var(--ink);font-weight:650;letter-spacing:-.01em}
.brand:hover{color:var(--ink)}
.brand .mark{flex:0 0 auto;display:block}
.brand small{font-weight:450;color:var(--muted);font-size:13px;letter-spacing:.01em}
nav.main{display:flex;gap:4px;margin-left:auto;flex-wrap:wrap;align-items:center}
nav.main a{display:inline-flex;align-items:center;min-height:40px;padding:0 11px;border-radius:999px;color:var(--ink-soft);text-decoration:none;font-size:14.5px;font-weight:520}
nav.main a:hover{background:var(--forest-050);color:var(--forest-700)}
nav.main a[aria-current="page"]{background:var(--forest-600);color:#fff}
nav.public a{font-size:15px}
main{padding:34px 0 72px}
footer.site{border-top:1px solid var(--line);background:var(--surface);color:var(--muted);font-size:13.5px;padding:26px 0}
footer.site .wrap{display:flex;gap:18px;flex-wrap:wrap;align-items:center;justify-content:space-between}
footer.site a{color:var(--muted);text-decoration:none;border-bottom:1px solid var(--line-strong)}
footer.site a:hover{color:var(--forest-700);border-bottom-color:var(--forest-500)}

/* --- typography --- */
h1,h2,h3{letter-spacing:-.02em;line-height:1.2;margin:0}
h1{font-size:clamp(28px,3.4vw,40px);font-weight:680}
h2{font-size:clamp(21px,2.2vw,26px);font-weight:660;margin:34px 0 10px}
h3{font-size:17px;font-weight:640;margin:22px 0 8px}
h1.display{font-family:var(--serif);font-weight:600;letter-spacing:-.025em}
p{margin:0 0 14px}
p.lede{font-size:clamp(17px,1.6vw,19.5px);color:var(--ink-soft);max-width:64ch;margin:10px 0 0}
p.note,.note{font-size:13.5px;color:var(--muted)}
.eyebrow{font-size:12px;font-weight:680;letter-spacing:.09em;text-transform:uppercase;color:var(--forest-600);margin:0 0 10px}
.eyebrow.amber{color:var(--amber-700)}
.rule{height:1px;background:var(--line);border:0;margin:26px 0}

/* --- surfaces --- */
/* overflow-x on the card itself: a wide table scrolls inside its card instead of widening
   the page. This is the mobile-safety net for every table rendered without an explicit
   .table-scroll wrapper. */
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:20px;box-shadow:var(--shadow-sm);overflow-x:auto}
.card.tight{padding:0;overflow:hidden;overflow-x:auto}
.card + .card{margin-top:16px}
.grid > .card{margin-top:0;display:flex;flex-direction:column}
.card-head{display:flex;gap:10px 12px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin-bottom:10px}
.card-head h3{margin:0}
.card-foot{margin-top:auto;padding-top:14px}
.panel{background:var(--ivory-deep);border:1px solid var(--line);border-radius:var(--radius);padding:18px}
.grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(215px,1fr))}
.grid.two{grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
.stack > * + *{margin-top:14px}
.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.row.end{justify-content:flex-end}
.spread{display:flex;gap:16px;align-items:baseline;justify-content:space-between;flex-wrap:wrap}

/* --- stats --- */
.stat{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:16px 18px}
.stat .k{font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--muted);font-weight:640}
.stat .v{font-size:clamp(22px,2.4vw,27px);font-weight:660;margin-top:6px;font-variant-numeric:tabular-nums;letter-spacing:-.02em}
.stat .sub{font-size:13px;color:var(--muted);margin-top:5px}
.stat.attn{border-color:var(--amber-line);background:var(--amber-050)}
.stat.attn .v{color:var(--amber-700)}

/* --- tables --- */
.table-scroll{overflow-x:auto;-webkit-overflow-scrolling:touch}
table{width:100%;border-collapse:collapse;font-size:14.5px}
th,td{text-align:left;padding:12px 14px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:11.5px;text-transform:uppercase;letter-spacing:.07em;color:var(--muted);font-weight:680;background:var(--ivory)}
tbody tr:last-child td{border-bottom:0}
tbody tr:hover{background:var(--forest-050)}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
.mono{font-family:var(--mono);font-size:12.5px;word-break:break-all}

/* --- pills --- */
.pill{display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border-radius:999px;font-size:12.5px;font-weight:620;border:1px solid var(--line-strong);background:var(--surface);color:var(--ink-soft);white-space:nowrap}
.pill.ok{color:var(--ok-700);border-color:var(--ok-line);background:var(--ok-050)}
.pill.warn{color:var(--amber-700);border-color:var(--amber-line);background:var(--amber-050)}
.pill.bad{color:var(--danger-700);border-color:var(--danger-line);background:var(--danger-050)}
.pill.info{color:var(--info-700);border-color:var(--info-line);background:var(--info-050)}
.tag{display:inline-block;padding:1px 7px;border-radius:5px;background:var(--ivory-deep);border:1px solid var(--line);font-size:11.5px;font-weight:600;color:var(--ink-soft);letter-spacing:.02em}

/* --- buttons --- */
.btn,button{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:44px;padding:0 18px;border-radius:999px;border:1px solid var(--forest-600);background:var(--forest-600);color:#fff;font:inherit;font-weight:620;font-size:15px;cursor:pointer;text-decoration:none;transition:background .12s ease,border-color .12s ease}
.btn:hover,button:hover{background:var(--forest-700);border-color:var(--forest-700);color:#fff}
.btn:active,button:active{background:var(--forest-800)}
.btn.secondary,button.secondary{background:var(--surface);color:var(--forest-700);border-color:var(--line-strong)}
.btn.secondary:hover,button.secondary:hover{background:var(--forest-050);border-color:var(--forest-500);color:var(--forest-700)}
.btn.ghost{background:transparent;border-color:transparent;color:var(--forest-700);padding:0 12px}
.btn.ghost:hover{background:var(--forest-050)}
.btn.small,button.small{min-height:36px;padding:0 13px;font-size:13.5px}
.btn.danger,button.danger{background:var(--danger-700);border-color:var(--danger-700)}
button:disabled,.btn[aria-disabled="true"]{opacity:.55;cursor:not-allowed}
.actions{display:flex;gap:10px;flex-wrap:wrap;align-items:center}

/* --- forms --- */
label{display:block;font-size:13.5px;font-weight:640;margin:16px 0 6px;color:var(--ink-soft)}
input,select,textarea{width:100%;min-height:44px;padding:10px 12px;border:1px solid var(--line-strong);border-radius:var(--radius-sm);font:inherit;background:var(--surface);color:var(--ink)}
input:focus,select:focus,textarea:focus{border-color:var(--forest-500);box-shadow:0 0 0 3px var(--forest-050)}
textarea{min-height:96px;resize:vertical}
.field-help{font-size:13px;color:var(--muted);margin:6px 0 0}
.inline-form{display:inline}

/* --- definition lists --- */
.kv{display:grid;grid-template-columns:minmax(140px,200px) 1fr;gap:8px 20px;font-size:14.5px;margin:0}
.kv dt{color:var(--muted);font-weight:520}
.kv dd{margin:0;word-break:break-word}

/* --- banners --- */
.banner{border:1px solid var(--amber-line);border-left:4px solid var(--amber-500);background:var(--amber-050);padding:13px 16px;border-radius:var(--radius-sm);margin:0 0 18px;font-size:14.5px;color:var(--ink-soft)}
.banner.info{border-color:var(--info-line);border-left-color:var(--info-700);background:var(--info-050)}
.banner.ok{border-color:var(--ok-line);border-left-color:var(--ok-700);background:var(--ok-050)}
.banner.bad{border-color:var(--danger-line);border-left-color:var(--danger-700);background:var(--danger-050)}
.empty{color:var(--muted);padding:26px;text-align:center;font-size:14.5px}

/* --- landing --- */
.hero{padding:52px 0 8px}
.hero .inner{display:grid;gap:44px;grid-template-columns:minmax(0,1.08fr) minmax(0,.92fr);align-items:center}
.hero h1{font-family:var(--serif);font-size:clamp(34px,4.6vw,54px);font-weight:600;line-height:1.06}
.hero .lede{font-size:clamp(17px,1.7vw,20px);color:var(--ink-soft);margin-top:16px;max-width:52ch}
.hero .actions{margin-top:26px}
.hero .fineprint{margin-top:18px;font-size:13.5px;color:var(--muted)}
.hero-art{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius-lg);box-shadow:var(--shadow);padding:20px}
.arch-card{padding:20px 22px;overflow-x:auto;-webkit-overflow-scrolling:touch}
.arch-card svg{display:block;width:100%;height:auto}
.landing-section{margin-top:48px}
.landing-section > h2:first-child{margin-top:0;margin-bottom:14px}
.principles{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));margin:0 0 8px}
.principle{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:20px}
.principle .n{width:30px;height:30px;border-radius:999px;background:var(--forest-050);color:var(--forest-700);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:14px;margin-bottom:12px}
.principle h3{margin:0 0 6px;font-size:16.5px}
.principle p{margin:0;font-size:14.5px;color:var(--ink-soft)}
.steps{display:grid;gap:18px;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));margin-top:6px}
.step .n{font-family:var(--serif);font-size:26px;color:var(--forest-500);font-weight:600}
.step h3{font-size:15.5px;margin:4px 0 6px}
.step p{font-size:14px;color:var(--ink-soft);margin:0}
.roles{display:grid;gap:14px;grid-template-columns:repeat(4,minmax(0,1fr))}
.role{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:18px}
.role h3{margin:0 0 6px;font-size:15.5px;display:flex;align-items:center;gap:8px}
.role p{margin:0;font-size:14px;color:var(--ink-soft)}
.role .dot{width:8px;height:8px;border-radius:999px;background:var(--forest-500);flex:0 0 auto}
.role.amber .dot{background:var(--amber-500)}
.role.ink .dot{background:var(--ink-soft)}
.cta-band{background:var(--forest-800);color:#fff;border-radius:var(--radius-lg);padding:34px;margin:48px 0 0}
.cta-band h2{color:#fff;margin:0 0 8px}
.cta-band p{color:#DCEBE1;max-width:60ch;margin:0 0 20px}
.cta-band .btn{background:#fff;border-color:#fff;color:var(--forest-800)}
.cta-band .btn:hover{background:var(--forest-050);color:var(--forest-800)}
.proof-strip{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));margin:22px 0 0}
.proof{background:var(--ivory-deep);border:1px solid var(--line);border-radius:var(--radius);padding:14px 16px}
.proof .v{font-size:20px;font-weight:660;font-variant-numeric:tabular-nums}
.proof .k{font-size:12.5px;color:var(--muted)}

/* --- investigation timeline --- */
.timeline{list-style:none;margin:0;padding:0;position:relative}
.timeline::before{content:"";position:absolute;left:15px;top:10px;bottom:10px;width:2px;background:var(--line)}
.timeline li{position:relative;padding:0 0 20px 46px}
.timeline li:last-child{padding-bottom:0}
.timeline .dot{position:absolute;left:4px;top:2px;width:24px;height:24px;border-radius:999px;background:var(--surface);border:2px solid var(--line-strong);display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;color:var(--muted)}
.timeline .dot.info{border-color:var(--info-line);background:var(--info-050);color:var(--info-700)}
.timeline .dot.ok{border-color:var(--ok-line);background:var(--ok-050);color:var(--ok-700)}
.timeline .dot.warn{border-color:var(--amber-line);background:var(--amber-050);color:var(--amber-700)}
.timeline .dot.bad{border-color:var(--danger-line);background:var(--danger-050);color:var(--danger-700)}
.timeline .when{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
.timeline .what{font-size:14.8px;color:var(--ink);margin-top:1px}
.timeline .kind{font-size:11.5px;font-weight:660;letter-spacing:.05em;text-transform:uppercase;color:var(--muted);margin-top:3px}
details.detail{margin-top:8px}
details.detail summary{cursor:pointer;font-size:12.5px;color:var(--forest-600);font-weight:600;min-height:28px;display:inline-flex;align-items:center;gap:5px}
details.detail[open] summary{margin-bottom:8px}
details.detail pre{margin:0;background:var(--ivory);border:1px solid var(--line);border-radius:var(--radius-sm);padding:12px;overflow:auto;max-height:320px;font-size:12px;line-height:1.5}
.evidence-list{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.evidence-list li{border:1px solid var(--line);border-radius:var(--radius-sm);padding:12px 14px;background:var(--surface)}
.evidence-list .ref{font-family:var(--mono);font-size:12.5px;color:var(--forest-700);word-break:break-all}
.finding{border-left:3px solid var(--forest-500);padding:2px 0 2px 16px;margin:0 0 16px}
.finding p{font-size:16px;color:var(--ink);margin:0}
.gate{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(190px,1fr))}
.gate .cell{background:var(--ivory);border:1px solid var(--line);border-radius:var(--radius-sm);padding:12px 14px}
.gate .k{font-size:11.5px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);font-weight:660}
.gate .v{font-weight:620;margin-top:3px;font-size:14.5px}
.disclosure{border:1px solid var(--line);border-radius:var(--radius);background:var(--surface)}
.disclosure > summary{cursor:pointer;padding:14px 18px;font-weight:620;min-height:44px;display:flex;align-items:center;gap:8px}
.disclosure[open] > summary{border-bottom:1px solid var(--line)}
.disclosure .body{padding:16px 18px}

/* --- public demo --- */
.demo-bar{background:var(--forest-800);color:#DCEBE1;font-size:13.5px;padding:9px 0}
.demo-bar .wrap{display:flex;gap:14px;align-items:center;flex-wrap:wrap}
.demo-bar strong{color:#fff}
.demo-bar a{color:#fff;text-decoration:underline}

/* --- attention --- */
.attn-list{list-style:none;margin:0;padding:0;display:grid;gap:12px}
.attn-item{border:1px solid var(--line);border-radius:var(--radius);padding:16px 18px;background:var(--surface)}
.attn-item.high{border-color:var(--amber-line);background:var(--amber-050)}
.attn-item h3{margin:0 0 4px;font-size:16px}
.attn-item p{margin:0 0 10px;font-size:14.5px;color:var(--ink-soft)}
.attn-item .actions{margin-top:2px}
.qr{background:#fff;border:1px solid var(--line);border-radius:var(--radius);padding:14px;display:inline-block}
.qr svg{display:block;width:220px;height:220px}
.hint{font-size:13px;color:var(--muted);margin-top:6px}

/* --- responsive --- */
@media (max-width:960px){
  .roles{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media (max-width:860px){
  .hero{padding:36px 0 4px}
  .hero .inner{grid-template-columns:1fr;gap:28px}
  .landing-section{margin-top:36px}
  header.site .wrap{min-height:auto;padding-top:10px;padding-bottom:10px;flex-wrap:wrap;gap:10px}
  nav.main{margin-left:0;width:100%;overflow-x:auto;padding-bottom:4px;-webkit-overflow-scrolling:touch}
  nav.main a{padding:0 10px;font-size:14px;white-space:nowrap;min-height:44px}
  main{padding:22px 0 56px}
  .kv{grid-template-columns:1fr;gap:2px 0}
  .kv dt{margin-top:8px}
  .steps{grid-template-columns:1fr}
  .cta-band{padding:24px;margin-top:36px}
}
@media (max-width:680px){
  .grid.two{grid-template-columns:1fr}
  .roles{grid-template-columns:1fr}
  .arch-card{padding:14px}
  .arch-card svg{min-width:560px}
}
@media (max-width:520px){
  .wrap{padding:0 16px}
  .stat .v{font-size:23px}
  th,td{padding:10px}
}
@media (prefers-reduced-motion:reduce){
  *{animation:none !important;transition:none !important;scroll-behavior:auto !important}
}
@media print{
  header.site,footer.site,nav.main,.actions{display:none !important}
  body{background:#fff}
  .card{box-shadow:none}
}
`;
