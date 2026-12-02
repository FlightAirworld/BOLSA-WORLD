// ============================================================
// CONFIGURACIÓN DEL BOT (edita aquí; es lo único que hay que tocar)
// ============================================================

export const CFG = {
  INVEST_EUR: 10,            // importe por defecto de cada compra (€)
  COMMISSION_EUR: 1,         // comisión por operación (€). Trade Republic: 1 €
  MAX_FEE_PCT: 5,            // si la comisión supera este % del importe, se advierte (o se omite)
  FEE_POLICY: "warn" as "warn" | "skip", // "warn": avisa con advertencia · "skip": no avisa de compras caras
  MIN_GAIN_PCT: 0,           // ganancia NETA mínima (tras comisiones) para avisar de VENDER por señal
  TAKE_PROFIT_PCT: 20,       // aviso de "objetivo alcanzado" (ganancia bruta). 0 = desactivado
  LOSS_ALERT_PCT: 10,        // primer aviso informativo de pérdida (bruta)
  LOSS_STEP_PCT: 10,         // nuevos avisos cada X % adicional de caída (-20 %, -30 %...)
  CONFIRMATIONS: 2,          // revisiones seguidas que debe repetirse un cambio de señal
  AUTO_SIM_CONSTANCIA: false // true = al avisar de compra, anota sola una posición simulada
};

// Activos vigilados: símbolo de la web -> símbolo de Yahoo Finance
export const WATCH: Record<string, { yahoo: string; name: string }> = {
  SAN:  { yahoo: "SAN.MC",  name: "Banco Santander" },
  IBE:  { yahoo: "IBE.MC",  name: "Iberdrola" },
  ITX:  { yahoo: "ITX.MC",  name: "Inditex" },
  AAPL: { yahoo: "AAPL",    name: "Apple" },
  NVDA: { yahoo: "NVDA",    name: "NVIDIA" },
  MSFT: { yahoo: "MSFT",    name: "Microsoft" },
  ASML: { yahoo: "ASML.AS", name: "ASML" },
  SAP:  { yahoo: "SAP.DE",  name: "SAP" },
  AIR:  { yahoo: "AIR.PA",  name: "Airbus" },
  IWDA: { yahoo: "IWDA.AS", name: "iShares Core MSCI World" }
};
export const FX_SYMBOL = { key: "EURUSD", yahoo: "EURUSD=X" };
