import assert from "node:assert/strict";
import { fromRow, toRowUpdate, simRow } from "../supabase/functions/_shared/store.ts";
import { evaluatePosition } from "../supabase/functions/_shared/rules.ts";

// Fila real de planned_positions -> modelo del bot
const row = { id: "abc-1", symbol: "SAN", status: "open", amount_eur: "10", entry_price: "10.946", currency: "€", units: "0.9135", real: false, sell_alerted_at: null, target_alerted_at: null, last_loss_step: 0 };
const p = fromRow(row);
assert.deepEqual([p.id, p.source, p.buy_price, p.invest_eur, p.sell_alerted, p.target_alerted, p.last_loss_step], ["abc-1", "sim", 10.946, 10, false, false, 0]);
assert.equal(fromRow({ ...row, real: true, sell_alerted_at: "2026-12-02T10:00:00Z" }).source, "manual");
assert.equal(fromRow({ ...row, sell_alerted_at: "2026-12-02T10:00:00Z" }).sell_alerted, true);

// Cambios del bot -> columnas
const now = "2026-12-02T10:30:00.000Z";
assert.deepEqual(toRowUpdate({ sell_alerted: true, last_loss_step: 2 }, now), { sell_alerted_at: now, last_loss_step: 2 });
assert.deepEqual(toRowUpdate({ sell_alerted: false, target_alerted: true }, now), { sell_alerted_at: null, target_alerted_at: now });
assert.deepEqual(toRowUpdate({}, now), {});

// Flujo completo: posición de la base de datos -> evento -> columnas a guardar
const r = evaluatePosition(p, 12, "hold"); // +9,6 %: sin eventos
assert.deepEqual(r.events, []);
const r2 = evaluatePosition(p, 13.2, "hold"); // +20,6 %: objetivo
assert.deepEqual(r2.events, ["target"]);
assert.deepEqual(Object.keys(toRowUpdate(r2.updates, now)), ["target_alerted_at"]);

// Compra simulada: columnas que existen en planned_positions
assert.deepEqual(simRow({ symbol: "AAPL", price: 200, units: 0.05, investEur: 10, currency: "US$", fx: 1.16 }),
  { symbol: "AAPL", status: "open", amount_eur: 10, entry_price: 200, currency: "US$", units: 0.05, entry_fx: 1.16, real: false });
console.log("Pruebas de store OK");
