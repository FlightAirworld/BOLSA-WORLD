// Backtest de la regla RSI + MACD + SMA20 con histórico diario (cierres completos).
// Uso (Node 22+):  node --experimental-strip-types tools/backtest.ts [años]
//      (Deno):     deno run --allow-net tools/backtest.ts [años]
//      Sin red:    node --experimental-strip-types tools/backtest.ts --demo
// Supuestos: la señal se confirma tras CONFIRMATIONS cierres seguidos, se opera al cierre
// SIGUIENTE, se paga comisión en cada operación y se vende solo con ganancia neta (como el bot).
import { calculateIndicators } from "../supabase/functions/_shared/indicators.ts";
import { CFG, WATCH } from "../supabase/functions/_shared/config.ts";
import { confirmSignal, netResult, type SignalState } from "../supabase/functions/_shared/rules.ts";

const args = process.argv.slice(2);
const DEMO = args.includes("--demo");
const YEARS = Number(args.find((a) => /^\d+$/.test(a)) ?? 5);
const INVEST = CFG.INVEST_EUR, FEE = CFG.COMMISSION_EUR;

async function history(yahoo: string): Promise<number[]> {
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahoo)}?range=${YEARS}y&interval=1d`, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  const c: (number | null)[] = j.chart.result[0].indicators.quote[0].close;
  const t: number[] = j.chart.result[0].timestamp;
  const meta = j.chart.result[0].meta;
  const out = c.filter((x): x is number => typeof x === "number" && x > 0);
  // quitar la vela de hoy si la sesión sigue abierta
  const end = meta?.currentTradingPeriod?.regular?.end, now = Date.now() / 1000;
  const lastDay = Math.floor((t[t.length - 1] + (meta?.gmtoffset ?? 0)) / 86400), today = Math.floor((now + (meta?.gmtoffset ?? 0)) / 86400);
  if (end && now < end && lastDay === today) out.pop();
  return out;
}
function synthetic(seed: number): number[] { // paseo aleatorio con deriva suave, solo para probar el script
  let s = seed, p = 100; const out: number[] = [];
  const rnd = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
  for (let i = 0; i < YEARS * 252; i++) { p *= 1 + (rnd() - 0.48) * 0.03; out.push(p); }
  return out;
}

function run(closes: number[]) {
  let st: SignalState | null = null, pos: { buy: number } | null = null, pendingExec: "buy" | "sell" | null = null;
  let eq = INVEST, peak = INVEST, mdd = 0, trades = 0, wins = 0, net = 0;
  for (let i = 34; i < closes.length; i++) {
    // ejecutar la orden decidida ayer al cierre de hoy
    if (pendingExec === "buy" && !pos) pos = { buy: closes[i] };
    else if (pendingExec === "sell" && pos) {
      const r = netResult(pos.buy, closes[i], INVEST, FEE);
      if (r.pct > CFG.MIN_GAIN_PCT) { trades++; if (r.eur > 0) wins++; net += r.eur; pos = null; }
    }
    pendingExec = null;
    const ind = calculateIndicators(closes.slice(0, i + 1)); if (!ind) continue;
    const c = confirmSignal(st, ind.signal, CFG.CONFIRMATIONS); st = c.state;
    if (c.changed && c.state.confirmed === "buy" && !pos) pendingExec = "buy";
    if (c.state.confirmed === "sell" && pos) pendingExec = "sell"; // el bot repite el intento mientras siga en venta
    const mark = net + (pos ? netResult(pos.buy, closes[i], INVEST, FEE).eur : 0);
    eq = INVEST + mark; peak = Math.max(peak, eq); mdd = Math.max(mdd, (peak - eq) / peak * 100);
  }
  const open = pos ? netResult(pos.buy, closes[closes.length - 1], INVEST, FEE).eur : 0;
  const bh = netResult(closes[34], closes[closes.length - 1], INVEST, FEE);
  return { trades, wins, net, open, mdd, bhEur: bh.eur, bhPct: bh.pct, bars: closes.length - 34 };
}

console.log(`Backtest ${DEMO ? "(DATOS SINTÉTICOS, solo demostración)" : `${YEARS} años`} · ${INVEST} € por operación · comisión ${FEE} €\n`);
console.log("Activo  Ops  Acierto  Neto cerrado  +Abierta  Caída máx.  Comprar y mantener");
let k = 0;
for (const [sym, meta] of Object.entries(WATCH)) {
  try {
    const closes = DEMO ? synthetic(++k * 7919) : await history(meta.yahoo);
    if (closes.length < 80) { console.log(`${sym.padEnd(7)} historial insuficiente`); continue; }
    const r = run(closes);
    const f = (n: number) => (n >= 0 ? "+" : "") + n.toFixed(2) + " €";
    console.log(`${sym.padEnd(7)} ${String(r.trades).padStart(3)}  ${(r.trades ? Math.round(r.wins / r.trades * 100) + " %" : "—").padStart(7)}  ${f(r.net).padStart(12)}  ${f(r.open).padStart(8)}  ${(r.mdd.toFixed(1) + " %").padStart(10)}  ${f(r.bhEur)} (${r.bhPct.toFixed(1)} %)`);
  } catch (e) { console.log(`${sym.padEnd(7)} error: ${(e as Error).message}`); }
}
console.log("\nOjo: el «acierto» sale alto por construcción (solo se vende con ganancia); lo que importa es la operación que queda abierta en pérdidas.\nLectura: si «Neto cerrado + Abierta» no supera con claridad a «Comprar y mantener», la regla no aporta valor.\nEl pasado no garantiza el futuro; con pocas operaciones la muestra es débil.");
