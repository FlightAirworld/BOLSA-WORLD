"use strict";
// BOLSA-WORLD · Criptomonedas de Kraken en tiempo real (10 más importantes que más se mueven) con COMPRA / VENDE.
// Precios: WebSocket público de Kraken (sin claves). Órdenes: Edge Function kraken-trade (solo propietario, con topes).
(() => {
  const KR = "https://api.kraken.com";
  const TRADE_URL = `${SUPABASE_URL}/functions/v1/kraken-trade`;
  const PORT_URL = `${SUPABASE_URL}/functions/v1/kraken-portfolio`;
  const EXCL = new Set(["ZUSD", "ZGBP", "ZCAD", "ZJPY", "ZAUD", "AUD", "CHF", "DAI", "PYUSD", "TUSD", "FDUSD", "RLUSD", "AUSD", "XUSD", "USDG"]);
  const TOP_BY_VOLUME = 25, SHOW = 10, MIN_BUY = 5, MAX_BUY = 25;
  const panel = document.getElementById("privatePanel");
  if (!panel) return;

  const style = document.createElement("style");
  style.textContent = `
.cl-sec{margin-top:8px}
.cl-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:12px 4px;border-bottom:1px solid #253249}
.cl-row:last-child{border-bottom:0}
.cl-info{flex:1 1 120px;min-width:100px;display:flex;flex-direction:column}
.cl-info b{font-size:16px}
.cl-info small{color:#91a0b8;font-size:12px}
.cl-price{flex:1 1 110px;font-weight:600;font-variant-numeric:tabular-nums;transition:color .4s}
.cl-price.cl-u{color:#3ddc97}.cl-price.cl-d{color:#ff6b6b}
.cl-pct{flex:0 0 76px;text-align:right;font-weight:600;font-variant-numeric:tabular-nums}
.cl-pct.up{color:#3ddc97}.cl-pct.down{color:#ff6b6b}
.cl-act{flex:1 1 100%;display:flex;gap:8px}
.cl-act button{flex:1;min-height:44px;padding:12px 0;border-radius:10px;border:1px solid transparent;font-weight:700;letter-spacing:.04em;cursor:pointer;font-size:13px}
.cl-buy{background:#12331f;color:#3ddc97;border-color:#1f6b43!important}
.cl-sell{background:#3a1519;color:#ff6b6b;border-color:#7a2a31!important}
.cl-act button:disabled{opacity:.35;cursor:not-allowed}
.cl-trend{flex:1 1 100%;display:grid;grid-template-columns:repeat(3,1fr);gap:6px;color:#91a0b8}
.cl-t{display:flex;flex-direction:column;align-items:center;gap:2px;padding:6px 2px;border-radius:10px;background:#0c1220;border:1px solid #1b2538;font-size:11px}
.cl-tl{font-size:10px;letter-spacing:.08em;color:#91a0b8}
.cl-t b{font-size:11px;letter-spacing:.04em}
.cl-t small{font-size:12px;font-weight:600;font-variant-numeric:tabular-nums}
.cl-t.up b,.cl-t.up small{color:#3ddc97}.cl-t.down b,.cl-t.down small{color:#ff6b6b}
@media(min-width:640px){.cl-act{flex:0 0 auto}.cl-act button{padding:9px 16px}}
.cl-ov{position:fixed;inset:0;background:rgba(3,6,14,.78);display:flex;align-items:center;justify-content:center;z-index:50;padding:16px}
.cl-card{background:#0f1626;border:1px solid #253249;border-radius:16px;padding:20px;max-width:380px;width:100%;color:#e8eefc}
.cl-card h3{margin:0 0 10px;font-size:18px}
.cl-card p{margin:6px 0;font-size:14px;color:#c4cee2}
.cl-card input{width:100%;box-sizing:border-box;margin:8px 0;padding:12px;border-radius:10px;border:1px solid #253249;background:#090d18;color:#fff;font-size:18px}
.cl-btns{display:flex;gap:10px;margin-top:14px}
.cl-btns button{flex:1;min-height:44px;padding:12px 0;border-radius:10px;border:1px solid #253249;background:#162036;color:#e8eefc;font-weight:700;cursor:pointer}
.cl-btns .cl-ok.buy{background:#1f6b43;border-color:#1f6b43}
.cl-btns .cl-ok.sell{background:#a3303a;border-color:#a3303a}
.cl-btns button:disabled{opacity:.5}
.cl-err{color:#ff8a8a!important}`;
  document.head.appendChild(style);

  const sec = document.createElement("section");
  sec.className = "telegram-section cl-sec";
  sec.innerHTML = '<div class="section-head"><div><p class="eyebrow">KRAKEN · TIEMPO REAL</p><h2>Criptomonedas más activas</h2></div><span id="clPill" class="pill pending">Conectando…</span></div>' +
    '<div id="clRows"><p class="muted tiny">Cargando mercado…</p></div>' +
    '<p id="clMsg" class="tiny" role="status" aria-live="polite"></p>' +
    '<p class="tiny muted">Las 10 monedas con más movimiento hoy (en euros) entre las 25 de mayor volumen que tu cuenta puede comprar en Kraken. «Hoy» = variación desde las 00:00 UTC. COMPRA y VENDE envían una orden real a mercado en Kraken: compra de 5 a 25 € por orden; VENDE vende todo tu saldo de esa moneda. Se pide confirmación siempre.</p>';
  panel.insertBefore(sec, panel.firstChild);
  const $c = (id) => document.getElementById(id);
  const rowsEl = $c("clRows"), pill = $c("clPill"), msgEl = $c("clMsg");

  let items = [], bySym = new Map(), holdings = {}, ws = null, running = false, lastWs = 0;
  let timers = [];
  const eurFmt = (n, d = 2) => new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR", minimumFractionDigits: d, maximumFractionDigits: d }).format(n);
  const fmtPrice = (n) => {
    const d = n >= 1000 ? 2 : n >= 1 ? 3 : n >= 0.01 ? 5 : 8;
    return new Intl.NumberFormat("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: d }).format(n) + " €";
  };
  const fmtAmt = (n) => new Intl.NumberFormat("es-ES", { maximumFractionDigits: 8 }).format(n);
  const say = (t, err) => { msgEl.textContent = t; msgEl.className = "tiny " + (err ? "cl-err" : "muted"); };
  const kget = async (p) => { const j = await (await fetch(KR + p)).json(); if (j.error?.length) throw new Error(j.error.join(", ")); return j.result; };
  const setPill = (ok, text) => { pill.textContent = text; pill.className = ok ? "pill" : "pill pending"; };
  const wsSymbol = (wsname) => String(wsname).replace(/^XBT\//, "BTC/").replace(/^XDG\//, "DOGE/");

  async function pickTop() {
    const [pairs, tick] = await Promise.all([kget("/0/public/AssetPairs"), kget("/0/public/Ticker")]);
    const out = [];
    for (const [k, p] of Object.entries(pairs)) {
      if (p.quote !== "ZEUR" || p.status !== "online" || k.endsWith(".d") || !p.wsname) continue;
      const base = String(p.base);
      if (EXCL.has(base) || /^(USD|EUR)[A-Z0-9]{0,2}$/.test(base) || /[a-z]/.test(base)) continue;
      const t = tick[k] ?? tick[p.altname]; if (!t) continue;
      const last = Number(t.c?.[0]), open = Number(t.o), vol = Number(t.v?.[1]) * Number(t.p?.[1] || t.c?.[0]);
      if (!(last > 0 && open > 0 && vol > 0)) continue;
      const sym = wsSymbol(p.wsname);
      out.push({ pair: p.altname, base: p.altname.replace(/EUR$/, ""), name: sym.split("/")[0], sym, open, last, pct: (last / open - 1) * 100, vol, dir: 0 });
    }
    out.sort((a, b) => b.vol - a.vol);
    return out.slice(0, TOP_BY_VOLUME);
  }

  // Pregunta a Kraken (solo validación, sin ejecutar nada) qué pares puede comprar tu cuenta (restricciones por país).
  const allowed = new Map();
  async function filterAllowed(pool) {
    const unknown = pool.filter((p) => !allowed.has(p.pair)).map((p) => p.pair);
    if (unknown.length) {
      try {
        const { data } = await sb.auth.getSession(); const tok = data?.session?.access_token;
        if (tok) {
          const r = await fetch(TRADE_URL, {
            method: "POST",
            headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
            body: JSON.stringify({ action: "check", pairs: unknown })
          });
          const d = await r.json().catch(() => ({}));
          if (r.ok && d.results) for (const [pair, v] of Object.entries(d.results)) allowed.set(pair, v.ok !== false);
        }
      } catch { /* si falla la comprobación se muestran todas */ }
    }
    return pool.filter((p) => allowed.get(p.pair) !== false);
  }
  const selectTop = (pool) => pool.slice().sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct)).slice(0, SHOW).sort((a, b) => b.pct - a.pct);

  function updateRow(it) {
    if (!it.el) return;
    it.el.querySelector(".cl-name").textContent = it.name;
    const h = holdings[it.base];
    it.el.querySelector(".cl-hold").textContent = h ? `Tienes ${fmtAmt(h.amount)}` : it.pair;
    const pr = it.el.querySelector(".cl-price");
    pr.textContent = fmtPrice(it.last);
    const pc = it.el.querySelector(".cl-pct");
    pc.textContent = `${it.pct >= 0 ? "+" : ""}${new Intl.NumberFormat("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(it.pct)}%`;
    pc.className = "cl-pct " + (it.pct >= 0 ? "up" : "down");
    it.el.querySelector(".cl-sell").disabled = !h;
    updateTrend(it);
    if (it.dir) {
      pr.classList.remove("cl-u", "cl-d"); pr.classList.add(it.dir > 0 ? "cl-u" : "cl-d");
      clearTimeout(it.ft); it.ft = setTimeout(() => pr.classList.remove("cl-u", "cl-d"), 700);
    }
  }

  // Tendencia en 10 min, 1 h y 2 h: precio actual frente al cierre de la vela de 1 min de hace ese tiempo.
  const PERIODS = [[600, "10 MIN"], [3600, "1 HORA"], [7200, "2 HORAS"]];
  const pctFmt = new Intl.NumberFormat("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "always" });
  function updateTrend(it) {
    const el = it.el && it.el.querySelector(".cl-trend"); if (!el || !it.refs) return;
    el.innerHTML = PERIODS.map(([sec, label]) => {
      const ref = it.refs[sec];
      if (!(ref > 0)) return `<div class="cl-t"><span class="cl-tl">${label}</span><b>—</b></div>`;
      const ch = (it.last / ref - 1) * 100;
      const dir = ch > 0 ? "up" : ch < 0 ? "down" : "";
      const word = dir === "up" ? "▲ SUBIENDO" : dir === "down" ? "▼ BAJANDO" : "● ESTABLE";
      return `<div class="cl-t ${dir}"><span class="cl-tl">${label}</span><b>${word}</b><small>${pctFmt.format(ch)}%</small></div>`;
    }).join("");
  }
  async function loadTrends() {
    if (!running) return;
    await Promise.all(items.map(async (it) => {
      try {
        const res = await kget("/0/public/OHLC?pair=" + it.pair + "&interval=1");
        const key = Object.keys(res).find((k) => k !== "last"); const rows = res[key] || [];
        const now = Date.now() / 1000; it.refs = {};
        for (const [sec] of PERIODS) {
          let ref = null; for (const r of rows) { if (r[0] <= now - sec) ref = Number(r[4]); else break; }
          it.refs[sec] = ref;
        }
        updateTrend(it);
      } catch { /* se reintenta en 1 minuto */ }
    }));
  }

  function buildRows() {
    rowsEl.replaceChildren();
    bySym = new Map(items.map((it) => [it.sym, it]));
    for (const it of items) {
      const r = document.createElement("div");
      r.className = "cl-row";
      r.innerHTML = '<div class="cl-info"><b class="cl-name"></b><small class="cl-hold"></small></div><div class="cl-price"></div><div class="cl-pct"></div>' +
        '<div class="cl-act"><button type="button" class="cl-buy">COMPRA</button><button type="button" class="cl-sell">VENDE</button></div><div class="cl-trend">Calculando tendencia…</div>';
      r.querySelector(".cl-buy").addEventListener("click", () => buyFlow(it));
      r.querySelector(".cl-sell").addEventListener("click", () => sellFlow(it));
      it.el = r; rowsEl.appendChild(r); updateRow(it);
    }
  }

  function applyTick(sym, last) {
    const it = bySym.get(sym); if (!it || !(last > 0)) return;
    it.dir = last > it.last ? 1 : last < it.last ? -1 : 0;
    it.last = last; it.pct = (last / it.open - 1) * 100; updateRow(it);
  }

  function connect() {
    if (!running || !items.length) return;
    try { ws?.close(); } catch { /* sin efecto */ }
    ws = new WebSocket("wss://ws.kraken.com/v2");
    ws.onopen = () => ws.send(JSON.stringify({ method: "subscribe", params: { channel: "ticker", symbol: items.map((i) => i.sym) } }));
    ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.channel === "ticker" && Array.isArray(m.data)) {
        lastWs = Date.now(); setPill(true, "En directo");
        for (const d of m.data) applyTick(d.symbol, Number(d.last));
      }
    };
    ws.onclose = () => { setPill(false, "Reconectando…"); if (running) setTimeout(connect, 3000); };
    ws.onerror = () => { try { ws.close(); } catch { /* sin efecto */ } };
  }

  async function pollFallback() {
    if (!running || !items.length || Date.now() - lastWs < 20000) return;
    try {
      const tick = await kget("/0/public/Ticker?pair=" + items.map((i) => i.pair).join(","));
      const vals = Object.values(tick);
      items.forEach((it) => { const t = tick[it.pair] ?? vals[items.indexOf(it)]; if (t) applyTick(it.sym, Number(t.c?.[0])); });
    } catch { /* se reintenta */ }
  }

  async function loadBalances() {
    try {
      const { data } = await sb.auth.getSession(); const tok = data?.session?.access_token; if (!tok) return;
      const r = await fetch(PORT_URL, { headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${tok}` } });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !Array.isArray(d.balances)) return;
      holdings = {};
      for (const b of d.balances) if (Number(b.amount) > 0) holdings[String(b.asset)] = { amount: Number(b.amount), eur: b.eur_value };
      items.forEach(updateRow);
    } catch { /* el saldo es informativo */ }
  }

  async function refreshPick() {
    try {
      const top = selectTop(await filterAllowed(await pickTop()));
      const same = top.length === items.length && top.every((t) => items.some((i) => i.sym === t.sym));
      if (same) { top.forEach((t) => { const it = bySym.get(t.sym); it.open = t.open; }); return; }
      items = top; buildRows(); connect(); loadTrends();
    } catch (e) { if (!items.length) { rowsEl.innerHTML = ""; say(`No se pudo cargar el mercado de Kraken: ${e.message || "error"}.`, true); setPill(false, "Sin datos"); } }
  }

  // ---------- Confirmación y envío de órdenes ----------
  function modal(title, nodes, label, kind, onConfirm) {
    const ov = document.createElement("div"); ov.className = "cl-ov";
    const card = document.createElement("div"); card.className = "cl-card";
    const h = document.createElement("h3"); h.textContent = title; card.appendChild(h);
    nodes.forEach((n) => card.appendChild(n));
    const err = document.createElement("p"); err.className = "cl-err"; card.appendChild(err);
    const btns = document.createElement("div"); btns.className = "cl-btns";
    const cancel = document.createElement("button"); cancel.type = "button"; cancel.textContent = "Cancelar";
    const ok = document.createElement("button"); ok.type = "button"; ok.className = "cl-ok " + kind; ok.textContent = label;
    btns.append(cancel, ok); card.appendChild(btns); ov.appendChild(card); document.body.appendChild(ov);
    const close = () => ov.remove();
    cancel.addEventListener("click", close);
    ov.addEventListener("click", (e) => { if (e.target === ov) close(); });
    ok.addEventListener("click", async () => {
      ok.disabled = cancel.disabled = true; err.textContent = ""; ok.textContent = "Enviando…";
      try { const text = await onConfirm(); close(); say(text, false); setTimeout(loadBalances, 3000); setTimeout(loadBalances, 10000); }
      catch (e) { err.textContent = e.message || "No se pudo enviar la orden."; ok.disabled = cancel.disabled = false; ok.textContent = label; }
    });
  }
  const para = (t) => { const p = document.createElement("p"); p.textContent = t; return p; };

  async function trade(it, side, extra) {
    const { data } = await sb.auth.getSession(); const tok = data?.session?.access_token;
    if (!tok) throw new Error("La sesión ha caducado: vuelve a iniciar sesión.");
    const r = await fetch(TRADE_URL, {
      method: "POST",
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
      body: JSON.stringify({ pair: it.pair, side, confirm: true, ...extra })
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.ok === false) throw new Error(d.error || `Error HTTP ${r.status}`);
    return d;
  }

  function buyFlow(it) {
    const inp = document.createElement("input");
    inp.type = "number"; inp.inputMode = "decimal"; inp.min = String(MIN_BUY); inp.max = String(MAX_BUY); inp.step = "1"; inp.value = "10";
    modal(`Comprar ${it.name}`, [
      para(`Compra a precio de mercado en ${it.pair}. ${it.last > 0 ? `Precio orientativo: ${fmtPrice(it.last)}.` : ""}`),
      para(`Importe en euros (mín. ${MIN_BUY} €, máx. ${MAX_BUY} € por orden):`), inp
    ], "Confirmar compra", "buy", async () => {
      const eur = Number(inp.value);
      if (!(eur >= MIN_BUY && eur <= MAX_BUY)) throw new Error(`El importe debe estar entre ${MIN_BUY} y ${MAX_BUY} €.`);
      await trade(it, "buy", { eur });
      return `Orden de compra enviada: ${eurFmt(eur)} de ${it.name}.`;
    });
  }

  function sellFlow(it) {
    const h = holdings[it.base];
    if (!h) { say(`No tienes saldo de ${it.name}.`, true); return; }
    const approx = h.eur != null ? ` (≈ ${eurFmt(Number(h.eur))})` : "";
    modal(`Vender ${it.name}`, [
      para(`Se venderá TODO tu saldo a precio de mercado:`),
      para(`${fmtAmt(h.amount)} ${it.name}${approx}`),
      para("La orden es real y no se puede deshacer.")
    ], "Confirmar venta", "sell", async () => {
      await trade(it, "sell", {});
      return `Orden de venta enviada: todo tu saldo de ${it.name}.`;
    });
  }

  // Permite usar COMPRA / VENDE desde la tabla «Resultado por compra» (siempre con confirmación).
  window.clTrade = { buy: buyFlow, sell: sellFlow };

  // Oculta las compras ya vendidas en «Resultado por compra». Los totales de ganancias y pérdidas no cambian.
  const pnlBody = document.getElementById("pnlRows");
  if (pnlBody) {
    const hideSold = () => pnlBody.querySelectorAll("tr").forEach((tr) => { tr.style.display = [...tr.querySelectorAll(".pill")].some((p) => p.textContent.trim() === "Vendida") ? "none" : ""; });
    new MutationObserver(hideSold).observe(pnlBody, { childList: true });
    hideSold();
  }

  // ---------- Arranque / parada según la sesión ----------
  function start() {
    if (running) return;
    running = true; lastWs = 0; setPill(false, "Conectando…");
    refreshPick().then(loadBalances);
    timers = [setInterval(refreshPick, 10 * 60e3), setInterval(pollFallback, 15e3), setInterval(() => { if (!document.hidden) loadTrends(); }, 60e3), setInterval(() => { if (!document.hidden) loadBalances(); }, 30e3)];
  }
  function stop() {
    running = false; timers.forEach(clearInterval); timers = [];
    try { ws?.close(); } catch { /* sin efecto */ }
    ws = null; items = []; holdings = {}; rowsEl.replaceChildren(); say("", false);
  }
  new MutationObserver(() => (panel.hidden ? stop() : start())).observe(panel, { attributes: true, attributeFilter: ["hidden"] });
  if (!panel.hidden) start();
})();
