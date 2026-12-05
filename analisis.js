"use strict";
// BOLSA-WORLD · Análisis de Kraken: resultado por moneda, ganancias por mes, tasa de aciertos,
// comisiones e informe para Hacienda. Solo lectura: usa kraken_autobuy_log (Supabase) y los
// precios que ya carga app.js. No envía órdenes ni toca saldos.
(function () {
  const RULES = ["dca", "dip", "dip10", "dip20", "dip25", "dip30", "manual"];
  const fee = () => (typeof FEE === "number" ? FEE : 0.004);
  const el = (id) => document.getElementById(id);
  const sg = (v) => `${v >= 0 ? "+" : "−"}${money(Math.abs(v))}`;
  const kl = (v) => (v >= 0 ? "up" : "down");
  let lots = null, chart = null, taxYear = null;

  async function load() {
    if (typeof sb === "undefined" || !sb) return;
    const { data, error } = await sb.from("kraken_autobuy_log").select("*")
      .in("rule", RULES).eq("status", "ok").order("created_at", { ascending: true }).limit(5000);
    if (error) { const p = el("anPill"); if (p) p.textContent = "Error al cargar"; return; }
    lots = data || [];
    render();
  }

  // Resultado de una compra vendida (mismo cálculo que «Ventas cerradas»).
  const soldValue = (l) => Number(l.volume) * Number(l.sell_price) * (1 - fee());
  const soldRes = (l) => soldValue(l) - Number(l.eur);

  function render() {
    if (!lots || !el("anPairRows")) return;
    const sold = lots.filter((l) => l.sold && Number(l.sell_price) > 0);
    const open = lots.filter((l) => !l.sold);
    const px = (typeof krakenPrices !== "undefined" && krakenPrices) || {};
    const openRes = (l) => { const p = px[String(l.pair).replace(/EUR$/, "")]; return p > 0 ? Number(l.volume) * p * (1 - fee()) - Number(l.eur) : null; };

    // 1) Resultado por moneda
    const by = {};
    const row = (pair) => (by[pair] ||= { pair, real: 0, lat: 0, n: 0, inv: 0 });
    sold.forEach((l) => { const r = row(l.pair); r.real += soldRes(l); r.n++; r.inv += Number(l.eur); });
    open.forEach((l) => { const r = row(l.pair), v = openRes(l); if (v !== null) r.lat += v; r.inv += Number(l.eur); });
    const pairs = Object.values(by).map((r) => ({ ...r, tot: r.real + r.lat })).sort((a, b) => b.tot - a.tot);
    el("anPairRows").innerHTML = pairs.length ? pairs.map((r) =>
      `<tr><td class="asset">${esc(r.pair.replace(/EUR$/, ""))}</td><td>${r.n}</td><td>${money(r.inv)}</td>` +
      `<td class="${kl(r.real)}">${sg(r.real)}</td><td class="${kl(r.lat)}">${sg(r.lat)}</td><td class="${kl(r.tot)}"><b>${sg(r.tot)}</b></td></tr>`).join("")
      : '<tr><td colspan="6" class="muted">Todavía no hay compras.</td></tr>';
    const best = pairs.find((r) => r.tot > 0);
    el("anBest").textContent = best ? `Mejor: ${best.pair.replace(/EUR$/, "")} (${sg(best.tot)})` : "—";

    // 2) Ganancias por mes (realizado, por fecha de venta)
    const months = {};
    sold.forEach((l) => { const d = new Date(l.sold_at || l.created_at); const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; months[k] = (months[k] || 0) + soldRes(l); });
    const keys = Object.keys(months).sort();
    const canvas = el("anMonthChart");
    if (canvas && window.Chart) {
      const labels = keys.map((k) => { const [y, m] = k.split("-"); return new Date(y, m - 1, 1).toLocaleDateString("es-ES", { month: "short", year: "2-digit" }); });
      const vals = keys.map((k) => Math.round(months[k] * 100) / 100);
      const cfg = { labels, datasets: [{ data: vals, backgroundColor: vals.map((v) => (v >= 0 ? "#4ade80" : "#f87171")), borderRadius: 6 }] };
      if (chart) { chart.data = cfg; chart.update(); }
      else chart = new Chart(canvas, { type: "bar", data: cfg, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => sg(c.parsed.y) } } }, scales: { x: { ticks: { color: "#91a0b8" }, grid: { display: false } }, y: { ticks: { color: "#91a0b8", callback: (v) => `${v} €` }, grid: { color: "#25324933" } } } } });
    }
    el("anMonthInfo").textContent = keys.length ? "Resultado realizado por mes de venta (tras comisión estimada)." : "Aún no hay ventas cerradas.";

    // 3) Tasa de aciertos
    const wins = sold.filter((l) => soldRes(l) >= 0), loss = sold.filter((l) => soldRes(l) < 0);
    const avg = (a) => (a.length ? a.reduce((s, l) => s + soldRes(l), 0) / a.length : 0);
    const rate = sold.length ? wins.length / sold.length * 100 : null;
    el("anRate").textContent = rate === null ? "—" : `${number(rate, 0)} %`;
    el("anRateSub").textContent = sold.length ? `${wins.length} de ${sold.length} ventas con ganancia` : "Sin ventas todavía";
    const aw = el("anAvgWin"); aw.textContent = wins.length ? sg(avg(wins)) : "—"; aw.className = wins.length ? "up" : "";
    const al = el("anAvgLoss"); al.textContent = loss.length ? sg(avg(loss)) : "—"; al.className = loss.length ? "down" : "";

    // 4) Comisiones (estimadas: no se guarda la comisión real en el registro)
    const sellFees = sold.reduce((s, l) => s + Number(l.volume) * Number(l.sell_price) * fee(), 0);
    const buyFeeEst = lots.reduce((s, l) => s + Number(l.eur) * fee(), 0);
    const gross = sold.reduce((s, l) => s + Math.max(0, soldRes(l)), 0);
    const totalFees = buyFeeEst + sellFees;
    el("anFees").textContent = money(totalFees);
    el("anFeesSub").textContent = `Compras ≈ ${money(buyFeeEst)} · ventas ≈ ${money(sellFees)}`;
    el("anFeesShare").textContent = gross > 0 ? `${number(totalFees / gross * 100, 0)} %` : "—";

    // 5) Informe para Hacienda
    const years = [...new Set(sold.map((l) => new Date(l.sold_at || l.created_at).getFullYear()))].sort((a, b) => b - a);
    const sel = el("anYear");
    if (years.length && (taxYear === null || !years.includes(taxYear))) taxYear = years[0];
    sel.innerHTML = years.map((y) => `<option value="${y}"${y === taxYear ? " selected" : ""}>${y}</option>`).join("") || "<option>—</option>";
    const ys = sold.filter((l) => new Date(l.sold_at || l.created_at).getFullYear() === taxYear)
      .sort((a, b) => Date.parse(a.sold_at || a.created_at) - Date.parse(b.sold_at || b.created_at));
    let tg = 0;
    el("anTaxRows").innerHTML = ys.length ? ys.map((l) => {
      const r = soldRes(l); tg += r;
      return `<tr><td>${new Date(l.created_at).toLocaleDateString("es-ES")}</td><td>${new Date(l.sold_at || l.created_at).toLocaleDateString("es-ES")}</td><td class="asset">${esc(String(l.pair).replace(/EUR$/, ""))}</td><td>${number(Number(l.volume), 6)}</td><td>${money(Number(l.eur))}</td><td>${money(soldValue(l))}</td><td class="${kl(r)}">${sg(r)}</td></tr>`;
    }).join("") + `<tr class="sold-total"><td colspan="6"><b>TOTAL ${taxYear}</b> <small class="muted">(${ys.length} ventas)</small></td><td class="${kl(tg)}"><b>${sg(tg)}</b></td></tr>`
      : '<tr><td colspan="7" class="muted">No hay ventas en este año.</td></tr>';
    el("anTaxRows").dataset.count = String(ys.length);
    el("anPill").textContent = "Actualizado"; el("anPill").className = "pill";
  }

  function csv() {
    if (!lots) return;
    const rows = lots.filter((l) => l.sold && Number(l.sell_price) > 0 && new Date(l.sold_at || l.created_at).getFullYear() === taxYear)
      .sort((a, b) => Date.parse(a.sold_at || a.created_at) - Date.parse(b.sold_at || b.created_at));
    if (!rows.length) return;
    const f = (n) => String(Math.round(n * 1e8) / 1e8).replace(".", ",");
    const lines = [["Fecha compra", "Fecha venta", "Moneda", "Unidades", "Coste EUR", "Ingreso EUR (tras comisión est.)", "Resultado EUR"].join(";")];
    rows.forEach((l) => lines.push([new Date(l.created_at).toISOString().slice(0, 10), new Date(l.sold_at || l.created_at).toISOString().slice(0, 10), String(l.pair).replace(/EUR$/, ""), f(Number(l.volume)), f(Number(l.eur)), f(soldValue(l)), f(soldRes(l))].join(";")));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" }));
    a.download = `kraken-ventas-${taxYear}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function start() {
    const sel = el("anYear"), btn = el("anCsv");
    if (!sel) return;
    sel.addEventListener("change", () => { taxYear = Number(sel.value); render(); });
    btn.addEventListener("click", csv);
    // Espera a que el panel privado esté visible (sesión iniciada) y refresca cada minuto.
    let started = false;
    setInterval(() => {
      const panel = el("privatePanel");
      if (!panel || panel.hidden || document.hidden) return;
      started = true; load();
    }, 60000);
    const first = setInterval(() => { const p = el("privatePanel"); if (p && !p.hidden && !started) { started = true; clearInterval(first); load(); } }, 1000);
    // Los precios en vivo cambian el resultado latente: repinta cada 30 s sin volver a pedir datos.
    setInterval(() => { if (!document.hidden) render(); }, 30000);
  }
  start();
})();
