// Inlined by the Worker so sign-in needs no external assets.
export const loginStyles = `
    :root {
      --bg: #030912;
      --panel: #071322;
      --panel-deep: #030a14;
      --line: rgba(148, 163, 184, .16);
      --text: #f3f9ff;
      --muted: #94a3b8;
      --cyan: #94a3b8;
      --blue: #94a3b8;
      --violet: #a78bfa;
    }
    * { box-sizing: border-box; }
    html { min-height: 100%; background: var(--bg); }
    body {
      min-width: 320px;
      min-height: 100vh;
      min-height: 100svh;
      margin: 0;
      padding: 20px;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow-x: hidden;
      color: var(--text);
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background:
        radial-gradient(70vw 60vw at 86% 8%, rgba(148, 163, 184, .12), transparent 62%),
        radial-gradient(52vw 50vw at 4% 86%, rgba(167, 139, 250, .1), transparent 62%),
        var(--bg);
    }
    body::before {
      content: "";
      position: fixed;
      inset: 0;
      pointer-events: none;
      opacity: .38;
      background-image:
        linear-gradient(rgba(148, 163, 184, .08) 1px, transparent 1px),
        linear-gradient(90deg, rgba(148, 163, 184, .08) 1px, transparent 1px);
      background-size: 44px 44px;
      -webkit-mask-image: linear-gradient(to bottom, black, transparent 88%);
      mask-image: linear-gradient(to bottom, black, transparent 88%);
    }
    .page {
      position: relative;
      z-index: 1;
      width: min(1140px, 100%);
      margin: auto;
    }
    .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 18px;
      margin: 0 4px 14px;
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .mark {
      width: 42px;
      height: 42px;
      display: grid;
      place-items: center;
      flex: 0 0 auto;
      color: #03101d;
      background: linear-gradient(145deg, #cbd5e1, #94a3b8 54%, #94a3b8);
      border-radius: 12px;
      box-shadow: 0 10px 34px rgba(148, 163, 184, .26), inset 0 1px rgba(255,255,255,.55);
    }
    .brand strong { display: block; font-size: 16px; line-height: 1.1; letter-spacing: .02em; }
    .brand span { display: block; margin-top: 4px; color: #8fa4b8; font-size: 10px; font-weight: 650; letter-spacing: .16em; text-transform: uppercase; }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-height: 34px;
      padding: 0 12px;
      color: #c8d9e8;
      font-size: 10px;
      font-weight: 750;
      letter-spacing: .12em;
      text-transform: uppercase;
      white-space: nowrap;
      border: 1px solid rgba(148, 163, 184, .22);
      border-radius: 999px;
      background: rgba(8, 20, 36, .72);
      backdrop-filter: blur(12px);
    }
    .pill i { width: 6px; height: 6px; border-radius: 50%; background: var(--cyan); box-shadow: 0 0 10px var(--cyan); }
    .workbench {
      position: relative;
      display: grid;
      grid-template-columns: minmax(0, 1.06fr) minmax(360px, .94fr);
      min-height: 650px;
      overflow: hidden;
      border: 1px solid rgba(147, 225, 254, .2);
      border-radius: 24px;
      box-shadow: 0 40px 120px rgba(0, 0, 0, .52), inset 0 1px rgba(255,255,255,.06);
      background: var(--panel-deep);
    }
    .aside {
      position: relative;
      display: flex;
      flex-direction: column;
      min-width: 0;
      padding: 38px 38px 30px;
      overflow: hidden;
      background:
        radial-gradient(110% 80% at 105% -5%, rgba(34, 211, 238, .18), transparent 45%),
        radial-gradient(80% 70% at 0% 100%, rgba(99, 102, 241, .12), transparent 60%),
        linear-gradient(155deg, #0b1d36 0%, #071322 54%, #040b15 100%);
    }
    .aside::before {
      content: "";
      position: absolute;
      inset: 0;
      pointer-events: none;
      background-image:
        linear-gradient(rgba(148, 163, 184, .065) 1px, transparent 1px),
        linear-gradient(90deg, rgba(148, 163, 184, .065) 1px, transparent 1px);
      background-size: 32px 32px;
      -webkit-mask-image: linear-gradient(to bottom, black, transparent 82%);
      mask-image: linear-gradient(to bottom, black, transparent 82%);
    }
    .aside::after {
      content: "";
      position: absolute;
      top: -145px;
      right: -125px;
      width: 340px;
      height: 340px;
      border: 1px solid rgba(148, 163, 184, .18);
      border-radius: 50%;
      box-shadow: 0 0 0 42px rgba(148, 163, 184, .035), 0 0 0 96px rgba(148, 163, 184, .025);
      pointer-events: none;
    }
    .eyebrow {
      position: relative;
      display: flex;
      align-items: center;
      gap: 10px;
      margin: 0;
      color: #8fc7d8;
      font-size: 10px;
      font-weight: 800;
      letter-spacing: .18em;
      text-transform: uppercase;
    }
    .eyebrow::before {
      content: "";
      width: 28px;
      height: 1px;
      background: linear-gradient(90deg, transparent, var(--cyan));
    }
    .intro-copy { position: relative; z-index: 1; margin-top: 36px; }
    .intro-copy h1 {
      max-width: 12ch;
      margin: 0 0 18px;
      font-size: clamp(40px, 4.5vw, 66px);
      font-weight: 750;
      line-height: .94;
      letter-spacing: -.055em;
    }
    .intro-copy h1 span { color: var(--cyan); }
    .lede {
      max-width: 35rem;
      margin: 0;
      color: #a9bacb;
      font-size: 14px;
      line-height: 1.65;
    }
    .feature-list { display: grid; gap: 13px; margin: 24px 0 26px; }
    .feature { display: flex; align-items: flex-start; gap: 11px; }
    .feature-icon {
      width: 30px;
      height: 30px;
      display: grid;
      place-items: center;
      flex: 0 0 auto;
      color: #9ee8f4;
      border: 1px solid rgba(148, 163, 184, .2);
      border-radius: 8px;
      background: rgba(148, 163, 184, .06);
    }
    .feature strong { display: block; font-size: 12px; line-height: 1.35; }
    .feature span { display: block; margin-top: 3px; color: #8196aa; font-size: 11px; line-height: 1.45; }
    .insight {
      position: relative;
      z-index: 1;
      margin-top: auto;
      padding: 13px;
      border: 1px solid rgba(148, 163, 184, .15);
      border-radius: 14px;
      background: rgba(2, 10, 22, .52);
      box-shadow: inset 0 1px rgba(255,255,255,.035);
      backdrop-filter: blur(10px);
    }
    .insight-head, .insight-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .insight-head { color: #8399ae; font-size: 9px; font-weight: 750; letter-spacing: .12em; text-transform: uppercase; }
    .insight-live { display: inline-flex; align-items: center; gap: 6px; color: #7ee7d7; white-space: nowrap; }
    .insight-live i { width: 5px; height: 5px; border-radius: 50%; background: #94a3b8; box-shadow: 0 0 8px #94a3b8; animation: signal-pulse 2.4s ease-in-out infinite; }
    .spark { display: block; width: 100%; height: 72px; margin: 10px 0 7px; overflow: visible; }
    .spark .area { fill: url(#spark-fill); }
    .spark .line { fill: none; stroke: #94a3b8; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; filter: drop-shadow(0 0 5px rgba(148, 163, 184, .25)); }
    .insight-foot { color: #6f8296; font-size: 9px; letter-spacing: .06em; text-transform: uppercase; }
    .access {
      position: relative;
      display: flex;
      flex-direction: column;
      justify-content: center;
      min-width: 0;
      padding: 38px 40px 30px;
      background:
        radial-gradient(120% 80% at 100% 0%, rgba(148, 163, 184, .08), transparent 46%),
        linear-gradient(180deg, #08172a, #050d19);
      border-left: 1px solid rgba(148, 163, 184, .13);
    }
    .access::before {
      content: "";
      position: absolute;
      top: 22%;
      bottom: 22%;
      left: -1px;
      width: 1px;
      background: linear-gradient(transparent, rgba(148, 163, 184, .38), transparent);
    }
    .access-form { width: 100%; max-width: 380px; margin: 0 auto; }
    .access-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
    .form-eyebrow { margin: 0 0 7px; color: var(--cyan); font-size: 9px; font-weight: 850; letter-spacing: .18em; text-transform: uppercase; }
    .access-form h2 { margin: 0; font-size: 28px; line-height: 1.1; letter-spacing: -.035em; }
    .form-sub { margin: 9px 0 23px; color: #91a5b8; font-size: 12.5px; line-height: 1.55; }
    .restricted {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex: 0 0 auto;
      padding: 6px 9px;
      color: #b9c9d7;
      font-size: 8px;
      font-weight: 800;
      letter-spacing: .1em;
      text-transform: uppercase;
      white-space: nowrap;
      border: 1px solid rgba(148, 163, 184, .24);
      border-radius: 999px;
      background: rgba(148, 163, 184, .06);
    }
    .restricted i { width: 5px; height: 5px; border-radius: 50%; background: #f59e0b; }
    .error {
      margin: 0 0 16px;
      padding: 11px 12px;
      color: #fecdd3;
      font-size: 12px;
      line-height: 1.45;
      border-left: 3px solid #fb7185;
      border-radius: 0 6px 6px 0;
      background: rgba(251, 113, 133, .08);
    }
    .form-label { display: block; margin-bottom: 9px; color: #c4d2df; font-size: 11px; font-weight: 750; letter-spacing: .04em; }
    .pin-wrap { position: relative; display: flex; align-items: center; }
    .pin-wrap svg { position: absolute; left: 16px; color: #67839b; pointer-events: none; }
    .pin-wrap input {
      width: 100%;
      height: 58px;
      padding: 0 16px 0 46px;
      border: 1px solid rgba(148, 163, 184, .26);
      border-radius: 9px;
      outline: none;
      color: #fff;
      background: #030a14;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 20px;
      font-weight: 650;
      letter-spacing: .34em;
      transition: border-color .18s ease, box-shadow .18s ease, background .18s ease;
    }
    .pin-wrap input::placeholder { color: #4d6276; letter-spacing: .34em; }
    .pin-wrap input:hover { border-color: rgba(148, 163, 184, .4); }
    .pin-wrap input:focus { border-color: var(--cyan); background: #04101e; box-shadow: 0 0 0 3px rgba(148, 163, 184, .14); }
    .form-actions { margin-top: 14px; }
    .form-actions button {
      width: 100%;
      height: 52px;
      border: 0;
      border-radius: 9px;
      outline: none;
      color: #03101d;
      background: linear-gradient(180deg, #cbd5e1, #94a3b8 62%, #94a3b8);
      box-shadow: 0 14px 38px rgba(148, 163, 184, .2);
      font-size: 13px;
      font-weight: 850;
      letter-spacing: .015em;
      cursor: pointer;
      transition: filter .18s ease, transform .18s ease, box-shadow .18s ease;
    }
    .form-actions button:hover { filter: brightness(1.05); transform: translateY(-1px); box-shadow: 0 18px 44px rgba(148, 163, 184, .27); }
    .form-actions button:active { transform: translateY(0); }
    .form-actions button:focus-visible, .pin-wrap input:focus-visible { outline: 2px solid #fff; outline-offset: 3px; }
    .button-note { display: flex; align-items: center; justify-content: center; gap: 7px; margin-top: 11px; color: #7f92a6; font-size: 10px; }
    .button-note i { width: 5px; height: 5px; border-radius: 50%; background: #94a3b8; }
    .admin-hint { margin: 21px 0 0; color: #6c7f93; font-size: 10.5px; line-height: 1.5; }
    .access-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      width: 100%;
      max-width: 380px;
      margin: 28px auto 0;
      padding-top: 17px;
      border-top: 1px solid rgba(148, 163, 184, .12);
      color: #6f8296;
      font-size: 9px;
      font-weight: 650;
      letter-spacing: .08em;
      text-transform: uppercase;
    }
    .access-foot span { display: inline-flex; align-items: center; gap: 7px; }
    .access-foot svg { color: #5d758b; }
    .page-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 18px;
      margin: 16px 5px 0;
      color: #5f7184;
      font-size: 10px;
      letter-spacing: .035em;
    }
    @keyframes signal-pulse { 0%, 100% { opacity: .45; } 50% { opacity: 1; } }
    @media (max-width: 920px) {
      .workbench { grid-template-columns: 1fr; min-height: 0; border-radius: 20px; }
      .aside { display: none; }
      .access { padding: 36px 32px 28px; }
      .access::before { display: none; }
      .page-footer { margin-inline: 4px; }
    }
    @media (max-width: 560px) {
      body { padding: 12px; }
      .topbar { margin: 0 2px 10px; }
      .pill { min-height: 31px; padding: 0 10px; }
      .pill span { display: none; }
      .mark { width: 38px; height: 38px; border-radius: 10px; }
      .access { padding: 30px 22px 24px; }
      .access-form h2 { font-size: 25px; }
      .form-sub { font-size: 12px; }
      .access-foot { margin-top: 24px; font-size: 8px; }
      .page-footer { align-items: flex-start; flex-direction: column; gap: 5px; margin: 12px 2px 0; }
    }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { animation-duration: .01ms !important; animation-iteration-count: 1 !important; transition-duration: .01ms !important; }
    }
`;
