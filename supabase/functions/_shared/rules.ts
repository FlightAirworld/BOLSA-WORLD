// Reglas puras (sin red ni base de datos): fáciles de probar.
import { CFG } from "./config.ts";
import type { Signal } from "./indicators.ts";

export const feePct = (investEur: number, fee = CFG.COMMISSION_EUR) => investEur > 0 ? (fee / investEur) * 100 : Infinity;
export const minInvestForFee = (fee = CFG.COMMISSION_EUR, maxPct = CFG.MAX_FEE_PCT) => Math.ceil(fee / (maxPct / 100));

export const grossPct = (buyPrice: number, price: number) => Math.round((price / buyPrice - 1) * 100 * 1e6) / 1e6; // redondeo: evita que -10 % exacto salga como -9,9999

/** Resultado neto en € y % tras comisión de compra y de venta. */
export function netResult(buyPrice: number, price: number, investEur: number, fee = CFG.COMMISSION_EUR) {
  const proceeds = investEur * (price / buyPrice) - fee;
  const cost = investEur + fee;
  return { eur: proceeds - cost, pct: ((proceeds - cost) / cost) * 100 };
}

export interface SignalState { confirmed: Signal | null; pending: Signal | null; count: number }
/** Un cambio de señal solo se confirma tras N revisiones seguidas. La primera vez no avisa. */
export function confirmSignal(prev: SignalState | null, sig: Signal, n = CFG.CONFIRMATIONS) {
  if (!prev || !prev.confirmed) return { state: { confirmed: sig, pending: null, count: 0 } as SignalState, changed: false };
  if (sig === prev.confirmed) return { state: { confirmed: sig, pending: null, count: 0 } as SignalState, changed: false };
  const count = prev.pending === sig ? prev.count + 1 : 1;
  if (count >= n) return { state: { confirmed: sig, pending: null, count: 0 } as SignalState, changed: true };
  return { state: { confirmed: prev.confirmed, pending: sig, count } as SignalState, changed: false };
}

export interface Position {
  id?: number | string; symbol: string; source: string; buy_price: number; units: number; invest_eur: number;
  sell_alerted: boolean; last_loss_step: number; target_alerted: boolean;
}
export type PosEvent = "sell" | "loss" | "target";

/** Qué avisos corresponden a una posición abierta y cómo cambian sus marcas. */
export function evaluatePosition(pos: Position, price: number, confirmed: Signal | null) {
  const g = grossPct(pos.buy_price, price);
  const net = netResult(pos.buy_price, price, pos.invest_eur);
  const events: PosEvent[] = [];
  const updates: Partial<Position> = {};

  if (confirmed === "sell" && !pos.sell_alerted && net.pct > CFG.MIN_GAIN_PCT) { events.push("sell"); updates.sell_alerted = true; }
  if (confirmed !== "sell" && pos.sell_alerted) updates.sell_alerted = false;

  const step = g <= -CFG.LOSS_ALERT_PCT ? 1 + Math.floor((-g - CFG.LOSS_ALERT_PCT) / CFG.LOSS_STEP_PCT) : 0;
  if (step > pos.last_loss_step) { events.push("loss"); updates.last_loss_step = step; }
  if (step === 0 && pos.last_loss_step !== 0) updates.last_loss_step = 0;

  if (CFG.TAKE_PROFIT_PCT > 0 && g >= CFG.TAKE_PROFIT_PCT && !pos.target_alerted) { events.push("target"); updates.target_alerted = true; }
  return { events, updates, gross: g, net, lossStep: step };
}

export type Parsed =
  | { cmd: "compre"; symbol: string; invest?: number; price?: number }
  | { cmd: "vendi"; symbol: string; price?: number }
  | { cmd: "cartera" | "ayuda" }
  | { cmd: "error"; message: string };

const num = (s?: string) => { if (s === undefined) return undefined; const n = Number(s.replace(",", ".")); return Number.isFinite(n) && n > 0 ? n : NaN; };

export function parseCommand(text: string, known: string[]): Parsed {
  const parts = text.trim().split(/\s+/);
  const cmd = (parts[0] || "").toLowerCase().replace(/^\//, "").replace(/@.*$/, "");
  if (cmd === "cartera" || cmd === "posiciones") return { cmd: "cartera" };
  if (cmd === "ayuda" || cmd === "help" || cmd === "start") return { cmd: "ayuda" };
  if (cmd === "compre" || cmd === "vendi") {
    const symbol = (parts[1] || "").toUpperCase();
    if (!symbol) return { cmd: "error", message: `Falta el símbolo. Ejemplo: /${cmd} SAN` };
    if (!known.includes(symbol)) return { cmd: "error", message: `No vigilo «${symbol}». Disponibles: ${known.join(", ")}` };
    if (cmd === "compre") {
      const invest = num(parts[2]), price = num(parts[3]);
      if (Number.isNaN(invest) || Number.isNaN(price)) return { cmd: "error", message: "Importe o precio no válidos. Ejemplo: /compre SAN 20 4,35" };
      return { cmd: "compre", symbol, invest, price };
    }
    const price = num(parts[2]);
    if (Number.isNaN(price)) return { cmd: "error", message: "Precio no válido. Ejemplo: /vendi SAN 4,60" };
    return { cmd: "vendi", symbol, price };
  }
  return { cmd: "error", message: "Comando no reconocido. Escribe /ayuda" };
}
