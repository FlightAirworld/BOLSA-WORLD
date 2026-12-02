import assert from "node:assert/strict";
import { calculateIndicators } from "../supabase/functions/_shared/indicators.ts";
import { confirmSignal, evaluatePosition, netResult, parseCommand, feePct, minInvestForFee } from "../supabase/functions/_shared/rules.ts";
import { splitClosedBars } from "../supabase/functions/_shared/yahoo.ts";

// indicadores: tendencia alcista limpia => compra o mantener, nunca venta; bajista => venta
const up = Array.from({ length: 60 }, (_, i) => 100 + i + (i % 3));
const down = Array.from({ length: 60 }, (_, i) => 200 - i * i * 0.04 + (i % 3));
assert.notEqual(calculateIndicators(up)!.signal, "sell");
assert.equal(calculateIndicators(down)!.signal, "sell");
assert.equal(calculateIndicators(up.slice(0, 20)), null);

// confirmación: 2 revisiones seguidas
let s = confirmSignal(null, "hold").state;
let r = confirmSignal(s, "buy"); assert.equal(r.changed, false); s = r.state;
r = confirmSignal(s, "buy"); assert.equal(r.changed, true); assert.equal(r.state.confirmed, "buy");
r = confirmSignal(r.state, "sell"); r = confirmSignal(r.state, "buy"); assert.equal(r.changed, false); // parpadeo no confirma

// comisiones
assert.equal(feePct(10), 10); assert.equal(minInvestForFee(), 20);
assert.ok(Math.abs(netResult(100, 110, 10, 1).eur - (11 - 1 - 11)) < 1e-9); // +10 % de 10 € = 1 €; neto −1 €

// posiciones: pérdida escalonada, venta solo con ganancia neta
const pos = { symbol: "SAN", source: "manual", buy_price: 100, units: 1, invest_eur: 100, sell_alerted: false, last_loss_step: 0, target_alerted: false };
assert.deepEqual(evaluatePosition(pos, 89, "hold").events, ["loss"]);
assert.deepEqual(evaluatePosition({ ...pos, last_loss_step: 1 }, 89, "hold").events, []);
assert.deepEqual(evaluatePosition({ ...pos, last_loss_step: 1 }, 79, "hold").events, ["loss"]); // −21 % => 2.º paso
assert.deepEqual(evaluatePosition(pos, 90, "sell").events, ["loss"]);                           // venta en pérdidas: no avisa de vender
assert.deepEqual(evaluatePosition(pos, 105, "sell").events, ["sell"]);
assert.deepEqual(evaluatePosition({ ...pos, sell_alerted: true }, 105, "sell").events, []);       // no repite
assert.deepEqual(evaluatePosition(pos, 135, "hold").events, ["target"]);

// comandos
const known = ["SAN", "AAPL"];
assert.deepEqual(parseCommand("/compre san 25 4,35", known), { cmd: "compre", symbol: "SAN", invest: 25, price: 4.35 });
assert.deepEqual(parseCommand("/vendi@mibot AAPL", known), { cmd: "vendi", symbol: "AAPL", price: undefined });
assert.equal(parseCommand("/compre XXX", known).cmd, "error");
assert.equal(parseCommand("/compre SAN -5", known).cmd, "error");

// vela del día en curso se descarta
const meta = { gmtoffset: 3600, currentTradingPeriod: { regular: { end: 1_700_030_000 } } };
const day0 = 1_700_000_000, ts = [day0 - 86400, day0];
let x = splitClosedBars(ts, [10, 11], meta, 1_700_001_000); assert.equal(x.partial, true); assert.equal(x.closed.length, 1);
x = splitClosedBars(ts, [10, 11], meta, 1_700_040_000); assert.equal(x.partial, false); assert.equal(x.closed.length, 2);
console.log("Todas las pruebas OK");
