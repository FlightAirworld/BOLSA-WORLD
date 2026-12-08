"use strict";
// BOLSA-WORLD · «Ventas cerradas»: columna GANANCIAS (euros ganados o perdidos en cada venta)
// y fila TOTAL (suma de ganancias menos pérdidas). Verde si es positivo, rojo si es negativo.
// Se actualiza solo: cada venta nueva (del bot o manual) entra en la lista y en el total.
(function () {
  if (typeof window.renderPnl !== "function") return;
  const original = window.renderPnl;

  // Tarjeta «Ganancia realizada»: muestra lo ganado menos lo perdido.
  function paintCard() {
    if (typeof botLots === "undefined" || !Array.isArray(botLots)) return;
    const el = document.getElementById("pnlGain"), sub = document.getElementById("pnlGainSub");
    if (!el || !sub) return;
    let gain = 0, loss = 0;
    for (const l of botLots) {
      if (!l.sold) continue;
      const r = Number(l.volume) * Number(l.sell_price) * (1 - FEE) - Number(l.eur);
      if (!Number.isFinite(r)) continue;
      if (r >= 0) gain += r; else loss -= r;
    }
    const net = gain - loss;
    const title = el.parentElement.querySelector("small");
    if (title) title.textContent = "GANANCIA REALIZADA NETA";
    el.textContent = signed(net);
    el.className = cls(net);
    sub.textContent = `${money(gain)} ganados − ${money(loss)} perdidos`;
  }

  function paint() {
    if (typeof botLots === "undefined" || !Array.isArray(botLots)) return;
    const body = document.getElementById("pnlSoldRows");
    if (!body) return;
    const head = body.closest("table")?.querySelector("thead th:last-child");
    if (head) head.textContent = "GANANCIAS";

    // Mismo cálculo y mismo orden que la tabla original (la venta más reciente arriba).
    const sold = botLots.filter(l => l.sold).map(l => ({
      res: Number(l.volume) * Number(l.sell_price) * (1 - FEE) - Number(l.eur),
      at: Date.parse(l.sold_at || l.created_at) || 0
    })).sort((a, b) => b.at - a.at);

    body.querySelectorAll(".sold-total").forEach(tr => tr.remove());
    const rows = [...body.querySelectorAll("tr")].filter(tr => tr.children.length === 9);
    if (!sold.length || rows.length !== sold.length) return;

    let total = 0;
    rows.forEach((tr, i) => {
      const r = Number.isFinite(sold[i].res) ? sold[i].res : 0;
      total += r;
      const td = tr.children[8];
      td.className = `row-act ${cls(r)}`;
      td.innerHTML = `<b>${signed(r)}</b>`;
    });

    const tr = document.createElement("tr");
    tr.className = "sold-total";
    tr.innerHTML = `<td colspan="8" style="border-top:2px solid #2a3550"><b>TOTAL</b> <small class="muted">(${sold.length} venta${sold.length === 1 ? "" : "s"}: ganancias − pérdidas)</small></td>` +
      `<td class="row-act ${cls(total)}" style="border-top:2px solid #2a3550;font-size:1.1em"><b>${signed(total)}</b></td>`;
    body.appendChild(tr);
  }

  window.renderPnl = function () {
    original.apply(this, arguments);
    try { paintCard(); } catch (e) { /* no rompe el panel */ }
    try { paint(); } catch (e) { /* no rompe el panel */ }
  };
  try { paintCard(); paint(); } catch (e) { /* aún no hay datos */ }
})();
