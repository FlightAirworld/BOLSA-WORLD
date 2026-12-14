"use strict";
// BOLSA-WORLD · Momentum (monedas que suben ≥ 5 % en 1 hora).
// Esta pantalla es de SOLO LECTURA: lee momentum_signals, price_snapshots, kraken_autobuy_config y kraken_autobuy_log de Supabase.
// La compra automática la hace la función momentum-buy (importe y tope diario en kraken_autobuy_config: momentum_eur, momentum_max_day).
// El apartado se crea solo (se inserta justo antes de «Registros de Telegram»), así que
// index.html solo necesita cargar este archivo.
(function () {
  const el = (id) => document.getElementById(id);
  const fee = () => (typeof FEE === "number" ? FEE : 0.004);
  const roundTrip = () => fee() * 2 * 100; // comisión estimada de ida y vuelta, en %
  const h = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v, d = 2) => Number(v).toLocaleString("es-ES", { minimumFractionDigits: d, maximumFractionDigits: d });
  const pct = (v) => `${v >= 0 ? "+" : "−"}${num(Math.abs(v))} %`;
  const cls = (v) => (v >= 0 ? "up" : "down");
  const price = (p) => { p = Number(p); return `${num(p, p < 1 ? 6 : 2)} €`; };
  const when = (ts) => new Date(ts).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  // Resultado neto (%) de comprar al precio de la señal y vender más tarde, tras comisiones estimadas.
  const net = (p0, p1) => { p0 = Number(p0); p1 = Number(p1); return p0 > 0 && p1 > 0 ? (p1 / p0 - 1) * 100 - roundTrip() : null; };
  const HORIZONS = [["price_1h", "mo1"], ["price_4h", "mo4"], ["price_24h", "mo24"]];
  let signals = [], lastTs = null, pairs = 0, top = [], topMsg = "", auto = null, momBuys = [];

  function build() {
    if (el("moRows")) return true;
    const anchor = el("telegram") || el("privatePanel");
    if (!anchor) return false;
    const sec = document.createElement("section");
    sec.className = "telegram-section";
    sec.id = "momentum";
    sec.innerHTML =
      '<div class="section-head"><div><p class="eyebrow">COMPRA AUTOMÁTICA · DINERO REAL</p><h2>Momentum: suben un 5 % o más en 1 h</h2></div><span id="moPill" class="pill pending">Cargando…</span></div>' +
      '<div class="summary-grid" style="margin-bottom:18px">' +
      '<div class="summary-card"><small>COMPRA AUTOMÁTICA</small><b id="moAutoState">—</b><span id="moAutoSub" class="tiny muted"></span></div>' +
      '<div class="summary-card"><small>COMPRAS DE HOY</small><b id="moAutoToday">—</b><span id="moAutoTodaySub" class="tiny muted"></span></div>' +
      '</div>' +
      '<div class="table-wrap" style="margin-bottom:18px"><table><thead><tr><th>MONEDA</th><th>SUBIDA EN ~1 H</th><th>ACCIÓN</th></tr></thead>' +
      '<tbody id="moQuickRows"><tr><td colspan="3" class="muted">Cargando…</td></tr></tbody></table></div>' +
      '<div class="summary-grid">' +
      '<div class="summary-card"><small>SEÑALES</small><b id="moCount">—</b><span id="moCountSub" class="tiny muted"></span></div>' +
      '<div class="summary-card"><small>RESULTADO MEDIO A 1 H</small><b id="mo1">—</b><span id="mo1Sub" class="tiny muted"></span></div>' +
      '<div class="summary-card"><small>RESULTADO MEDIO A 4 H</small><b id="mo4">—</b><span id="mo4Sub" class="tiny muted"></span></div>' +
      '<div class="summary-card"><small>RESULTADO MEDIO A 24 H</small><b id="mo24">—</b><span id="mo24Sub" class="tiny muted"></span></div>' +
      '</div>' +
      '<div class="section-head" style="margin-top:26px"><div><h2 style="font-size:20px">Las que más suben ahora</h2></div></div>' +
      '<div class="table-wrap"><table><thead><tr><th>MONEDA</th><th>PRECIO</th><th>SUBIDA EN ~1 H</th><th>ACCIÓN</th></tr></thead>' +
      '<tbody id="moTopRows"><tr><td colspan="4" class="muted">Cargando…</td></tr></tbody></table></div>' +
      '<p id="moTopInfo" class="tiny muted"></p>' +
      '<div class="section-head" style="margin-top:26px"><div><h2 style="font-size:20px">Señales (suben un 5 % o más)</h2></div></div>' +
      '<div class="table-wrap"><table><thead><tr><th>FECHA</th><th>MONEDA</th><th>SUBIÓ EN 1 H</th><th>PRECIO SEÑAL</th><th>A 1 H</th><th>A 4 H</th><th>A 24 H</th><th>BOT</th><th>ACCIÓN</th></tr></thead>' +
      '<tbody id="moRows"><tr><td colspan="9" class="muted">Cargando…</td></tr></tbody></table></div>' +
      '<p id="moInfo" class="tiny muted"></p>' +
      '<p class="tiny muted">Compra automática: cuando una moneda sube un 5 % o más en 1 hora, el bot compra con REAL el importe indicado arriba (hasta el máximo diario) y esa compra se vende con las mismas reglas que las demás. ' +
      'La columna BOT indica si el bot compró esa señal. Los resultados a 1 h, 4 h y 24 h de cada señal se rellenan solos con el tiempo y descuentan una comisión estimada de ida y vuelta (' + num(roundTrip(), 1) + ' %).<br>' +
      'El botón COMPRAR es manual y distinto de la compra automática: abre la confirmación habitual y, si aceptas, envía una orden REAL a mercado en Kraken (de 5 a 25 €). ' +
      'Esa compra queda registrada como compra manual y el bot la vigila como las demás. El precio de la señal puede ser antiguo: mira el precio actual antes de comprar.</p>';
    if (anchor.id === "telegram") anchor.parentNode.insertBefore(sec, anchor);
    else anchor.appendChild(sec);
    return true;
  }

  function setPill(text, pending) {
    const p = el("moPill");
    if (!p) return;
    p.textContent = text;
    p.className = pending ? "pill pending" : "pill";
  }

  function render() {
    if (!el("moRows")) return;
    const rows = signals || [];
    el("moCount").textContent = String(rows.length);
    el("moCountSub").textContent = rows.length ? `Última: ${when(rows[0].created_at)}` : "Todavía ninguna";

    // Estado de la compra automática y compras de hoy (el día se cuenta en UTC, igual que los topes del bot).
    const stEl = el("moAutoState");
    if (stEl) {
      if (!auto) {
        stEl.textContent = "—"; stEl.className = "";
        el("moAutoSub").textContent = "No se pudo leer la configuración.";
      } else {
        const on = auto.enabled === true && auto.momentum_enabled === true;
        stEl.textContent = on ? "ACTIVA" : "PAUSADA";
        stEl.className = on ? "up" : "down";
        el("moAutoSub").textContent = `${num(Number(auto.momentum_eur), 2)} € por compra · máx. ${auto.momentum_max_day} al día · se revisa cada minuto`;
      }
    }
    const tdEl = el("moAutoToday");
    if (tdEl) {
      const d = new Date(), dayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
      const today = momBuys.filter((b) => b.status !== "error" && Date.parse(b.created_at) >= dayStart);
      tdEl.textContent = auto ? `${today.length} de ${auto.momentum_max_day}` : String(today.length);
      const ok = momBuys.filter((b) => b.status !== "error");
      el("moAutoTodaySub").textContent = ok.length ? `Última compra automática: ${when(ok[0].created_at)}` : "Todavía ninguna compra automática";
    }

    HORIZONS.forEach(([col, id]) => {
      const vals = rows.map((r) => net(r.price, r[col])).filter((v) => v !== null);
      const b = el(id), s = el(id + "Sub");
      if (!vals.length) { b.textContent = "—"; b.className = ""; s.textContent = "Sin datos aún"; return; }
      const avg = vals.reduce((a, v) => a + v, 0) / vals.length;
      b.textContent = pct(avg);
      b.className = cls(avg);
      s.textContent = `${vals.filter((v) => v > 0).length} de ${vals.length} con ganancia`;
    });

    // Compras automáticas por señal: la nota de cada compra termina en «(señal N)».
    const botBy = new Map();
    momBuys.forEach((b) => { const m = /señal (\d+)\)/.exec(String(b.note || "")); if (m && !botBy.has(m[1])) botBy.set(m[1], b); });

    el("moRows").innerHTML = rows.length ? rows.slice(0, 50).map((r) => {
      const cells = HORIZONS.map(([col]) => {
        const v = net(r.price, r[col]);
        return v === null ? '<td class="muted">…</td>' : `<td class="${cls(v)}">${pct(v)}</td>`;
      }).join("");
      const bb = botBy.get(String(r.id));
      const botCell = !bb ? '<td class="muted">—</td>'
        : bb.status === "error" ? '<td class="down">Error</td>'
        : `<td class="up">Comprada ${num(Number(bb.eur), 2)} €</td>`;
      return `<tr><td>${when(r.created_at)}</td><td class="asset">${h(String(r.pair).replace(/EUR$/, ""))}</td>` +
        `<td class="up">${pct(Number(r.pct_1h))}</td><td>${price(r.price)}</td>${cells}${botCell}` +
        `<td class="row-act"><button type="button" class="ra-buy" data-pair="${h(r.pair)}">COMPRAR</button></td></tr>`;
    }).join("") : '<tr><td colspan="9" class="muted">Aún no hay señales: aparece una cuando una moneda sube un 5 % o más en 1 hora.</td></tr>';

    const age = lastTs ? Math.max(0, Math.round((Date.now() - Date.parse(lastTs)) / 60000)) : null;

    const quick = el("moQuickRows");
    if (quick) {
      quick.innerHTML = top.length ? top.slice(0, 3).map((t) =>
        `<tr><td class="asset">${h(String(t.pair).replace(/EUR$/, ""))}</td><td class="${cls(t.pct)}">${pct(t.pct)}</td>` +
        `<td class="row-act"><button type="button" class="ra-buy" data-pair="${h(t.pair)}">COMPRAR</button></td></tr>`
      ).join("") : `<tr><td colspan="3" class="muted">${h(topMsg || "Todavía no hay datos.")}</td></tr>`;
    }

    const tb = el("moTopRows");
    if (tb) {
      tb.innerHTML = top.length ? top.map((t) =>
        `<tr><td class="asset">${h(String(t.pair).replace(/EUR$/, ""))}</td><td>${price(t.price)}</td>` +
        `<td class="${cls(t.pct)}">${pct(t.pct)}</td>` +
        `<td class="row-act"><button type="button" class="ra-buy" data-pair="${h(t.pair)}">COMPRAR</button></td></tr>`
      ).join("") : `<tr><td colspan="4" class="muted">${h(topMsg || "Todavía no hay datos.")}</td></tr>`;
      el("moTopInfo").textContent = top.length
        ? `Comparado con el precio de hace ~1 h. Precios guardados hace ${age} min (se actualizan cada 5 min): comprueba el precio actual antes de comprar.`
        : "";
    }

    if (age === null) setPill("Sin datos", true);
    else if (age > 15) setPill(`Parado hace ${age} min`, true);
    else setPill("Activo", false);
    el("moInfo").textContent = age === null
      ? "Todavía no hay precios guardados."
      : `Guardando los precios de ${pairs} monedas cada 5 minutos · último registro hace ${age} min.`;
  }

  async function load() {
    if (typeof sb === "undefined" || !sb) return;
    const s = await sb.from("momentum_signals").select("*").order("created_at", { ascending: false }).limit(200);
    if (s.error) { setPill("Error al cargar", true); return; }
    signals = s.data || [];
    // Configuración de la compra automática y compras ya hechas por el bot (solo lectura).
    const [cf, lg] = await Promise.all([
      sb.from("kraken_autobuy_config").select("enabled,momentum_enabled,momentum_eur,momentum_max_day").eq("id", 1).limit(1),
      sb.from("kraken_autobuy_log").select("id,pair,created_at,status,note,eur,price").eq("rule", "dca").like("note", "Momentum%").order("created_at", { ascending: false }).limit(300)
    ]);
    auto = cf.data && cf.data[0] ? cf.data[0] : null;
    momBuys = lg.data || [];
    const l = await sb.from("price_snapshots").select("ts").order("ts", { ascending: false }).limit(1);
    lastTs = l.data && l.data[0] ? l.data[0].ts : null;
    pairs = 0;
    if (lastTs) {
      const c = await sb.from("price_snapshots").select("pair", { count: "exact", head: true }).eq("ts", lastTs);
      pairs = c.count || 0;
    }
    // Mayores subidas: precio guardado más reciente frente al de hace ~1 h (entre 50 y 75 min antes).
    top = []; topMsg = "";
    if (lastTs) {
      const lastMs = Date.parse(lastTs);
      const [cur, refRes, first] = await Promise.all([
        sb.from("price_snapshots").select("pair,price").eq("ts", lastTs).limit(1000),
        sb.from("price_snapshots").select("pair,price,ts")
          .gte("ts", new Date(lastMs - 75 * 60000).toISOString()).lte("ts", new Date(lastMs - 50 * 60000).toISOString()).limit(1000),
        sb.from("price_snapshots").select("ts").order("ts", { ascending: true }).limit(1)
      ]);
      const ref = new Map();
      (refRes.data || []).forEach((r) => {
        const d = Math.abs(lastMs - 3600000 - Date.parse(r.ts)), c = ref.get(r.pair);
        if (!c || d < c.d) ref.set(r.pair, { p: Number(r.price), d });
      });
      (cur.data || []).forEach((c) => {
        const rf = ref.get(c.pair), p = Number(c.price);
        if (rf && rf.p > 0 && p > 0) top.push({ pair: c.pair, price: p, pct: (p / rf.p - 1) * 100 });
      });
      top.sort((a, b) => b.pct - a.pct);
      top = top.slice(0, 10);
      if (!top.length) {
        const elapsed = first.data && first.data[0] ? (lastMs - Date.parse(first.data[0].ts)) / 60000 : 0;
        topMsg = elapsed < 50
          ? `Necesita ~1 hora de historial: faltan unos ${Math.max(1, Math.ceil(50 - elapsed))} min.`
          : "No hay un precio de hace ~1 h con el que comparar.";
      }
    }
    render();
  }

  // COMPRA: reutiliza el flujo con confirmación de crypto-live.js (importe 5–25 €, solo propietario, con aviso por Telegram).
  // No se pasa precio (last: 0) para no mostrar como «orientativo» el precio de una señal antigua.
  function onBuyClick(e) {
    const btn = e.target.closest("button.ra-buy[data-pair]");
    if (!btn || btn.disabled) return;
    const pair = btn.dataset.pair, base = String(pair).replace(/EUR$/, "");
    if (!window.clTrade || typeof window.clTrade.buy !== "function") {
      const i = el("moInfo");
      if (i) i.textContent = "La compra no está disponible ahora mismo: recarga la página e inténtalo de nuevo.";
      return;
    }
    window.clTrade.buy({ pair, base, name: base, last: 0 });
  }

  function start() {
    if (!build()) return;
    el("moQuickRows").addEventListener("click", onBuyClick);
    el("moRows").addEventListener("click", onBuyClick);
    el("moTopRows").addEventListener("click", onBuyClick);
    // Espera a que el panel privado esté visible (sesión iniciada) y refresca cada minuto.
    let started = false;
    setInterval(() => {
      const panel = el("privatePanel");
      if (!panel || panel.hidden || document.hidden) return;
      started = true; load();
    }, 60000);
    const first = setInterval(() => {
      const p = el("privatePanel");
      if (p && !p.hidden && !started) { started = true; clearInterval(first); load(); }
    }, 1000);
  }
  start();
})();
