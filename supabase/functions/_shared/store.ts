// Acceso a TUS tablas de Supabase: planned_positions, signal_state y bw_config.
// Usa la API REST con la clave de servicio (no hace falta ninguna librería).
import type { Position, SignalState } from "./rules.ts";
import type { Signal } from "./indicators.ts";

export type StoredPosition = Position & { id: string; currency: string };

// ---------- Conversión fila <-> modelo del bot (funciones puras, con pruebas) ----------
export function fromRow(r: any): StoredPosition {
  return {
    id: String(r.id), symbol: r.symbol, source: r.real ? "manual" : "sim",
    buy_price: Number(r.entry_price), units: Number(r.units ?? 0), invest_eur: Number(r.amount_eur),
    currency: r.currency ?? "€",
    sell_alerted: !!r.sell_alerted_at, last_loss_step: Number(r.last_loss_step ?? 0), target_alerted: !!r.target_alerted_at
  };
}
/** Cambios del modelo del bot -> columnas de planned_positions. */
export function toRowUpdate(u: Partial<Position>, nowIso = new Date().toISOString()) {
  const o: Record<string, unknown> = {};
  if (u.sell_alerted !== undefined) o.sell_alerted_at = u.sell_alerted ? nowIso : null;
  if (u.target_alerted !== undefined) o.target_alerted_at = u.target_alerted ? nowIso : null;
  if (u.last_loss_step !== undefined) o.last_loss_step = u.last_loss_step;
  return o;
}
export function simRow(p: { symbol: string; price: number; units: number; investEur: number; currency: string; fx: number }) {
  return { symbol: p.symbol, status: "open", amount_eur: p.investEur, entry_price: p.price, currency: p.currency, units: p.units, entry_fx: p.fx, real: false };
}

// ---------- REST ----------
const base = () => `${Deno.env.get("SUPABASE_URL")}/rest/v1`;
const hdr = (extra: Record<string, string> = {}) => {
  const k = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  return { apikey: k, Authorization: `Bearer ${k}`, "Content-Type": "application/json", ...extra };
};
async function rest(path: string, init: RequestInit & { prefer?: string } = {}) {
  const r = await fetch(`${base()}/${path}`, { ...init, headers: hdr(init.prefer ? { Prefer: init.prefer } : {}) });
  if (!r.ok) throw new Error(`BD ${path.split("?")[0]} HTTP ${r.status}`);
  return r;
}

export async function getConfig(key: string): Promise<string | null> {
  const rows = await (await rest(`bw_config?key=eq.${encodeURIComponent(key)}&select=value`)).json();
  return rows?.[0]?.value ?? null;
}

export async function loadSignalStates(): Promise<Map<string, SignalState>> {
  const rows: any[] = await (await rest("signal_state?select=symbol,signal,candidate,runs")).json();
  return new Map(rows.map((s) => [s.symbol, { confirmed: (s.signal ?? null) as Signal | null, pending: (s.candidate ?? null) as Signal | null, count: Number(s.runs ?? 0) }]));
}
export async function saveSignalState(symbol: string, st: SignalState) {
  await rest("signal_state?on_conflict=symbol", { method: "POST", prefer: "resolution=merge-duplicates",
    body: JSON.stringify({ symbol, signal: st.confirmed, candidate: st.pending, runs: st.count, updated_at: new Date().toISOString() }) });
}

export async function loadOpenPositions(): Promise<StoredPosition[]> {
  const rows: any[] = await (await rest("planned_positions?status=eq.open&select=*")).json();
  return rows.map(fromRow);
}
export async function insertSimPosition(p: Parameters<typeof simRow>[0]) {
  await rest("planned_positions", { method: "POST", body: JSON.stringify(simRow(p)) });
}
export async function updatePosition(id: string, u: Partial<Position>) {
  const body = toRowUpdate(u);
  if (Object.keys(body).length) await rest(`planned_positions?id=eq.${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) });
}
export async function closePosition(id: string, price: number) {
  await rest(`planned_positions?id=eq.${encodeURIComponent(id)}`, { method: "PATCH",
    body: JSON.stringify({ status: "closed", exit_price: price, closed_at: new Date().toISOString(), sell_alerted_at: new Date().toISOString() }) });
}
