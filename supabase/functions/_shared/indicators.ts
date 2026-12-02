// RSI(14) + MACD(12,26,9) + SMA(20). Misma lógica que la web (app.js).
// Debe recibir SOLO cierres de sesiones completas.
export type Signal = "buy" | "sell" | "hold";
export interface Indicators { rsi: number; macd: number; macdSignal: number; sma20: number; signal: Signal; samples: number }

function emaSeries(values: number[], period: number): number[] {
  if (values.length < period) return [];
  const k = 2 / (period + 1), out: number[] = [];
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out.push(prev);
  for (let i = period; i < values.length; i++) { prev = values[i] * k + prev * (1 - k); out.push(prev); }
  return out;
}

export function calculateIndicators(closes: number[]): Indicators | null {
  if (!Array.isArray(closes) || closes.length < 35) return null;
  const v = closes.map(Number);
  if (v.some((x) => !Number.isFinite(x) || x <= 0)) return null;
  const ch = v.slice(1).map((x, i) => x - v[i]);
  const gains = ch.map((x) => Math.max(x, 0)), losses = ch.map((x) => Math.max(-x, 0));
  let ag = gains.slice(0, 14).reduce((a, b) => a + b, 0) / 14;
  let al = losses.slice(0, 14).reduce((a, b) => a + b, 0) / 14;
  let rsi = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = 14; i < gains.length; i++) {
    ag = (ag * 13 + gains[i]) / 14; al = (al * 13 + losses[i]) / 14;
    rsi = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  const e12 = emaSeries(v, 12), e26 = emaSeries(v, 26);
  if (!e12.length || !e26.length) return null;
  const o12 = v.length - e12.length, o26 = v.length - e26.length, start = Math.max(o12, o26);
  const macd: number[] = [];
  for (let i = start; i < v.length; i++) macd.push(e12[i - o12] - e26[i - o26]);
  const sig = emaSeries(macd, 9);
  if (!sig.length) return null;
  const macdValue = macd[macd.length - 1], signalValue = sig[sig.length - 1];
  const sma20 = v.slice(-20).reduce((a, b) => a + b, 0) / 20, price = v[v.length - 1];
  let signal: Signal = "hold";
  if (price > sma20 && macdValue > signalValue && rsi >= 50 && rsi < 70) signal = "buy";
  else if (price < sma20 && macdValue < signalValue && rsi < 50) signal = "sell";
  return { rsi, macd: macdValue, macdSignal: signalValue, sma20, signal, samples: v.length };
}
