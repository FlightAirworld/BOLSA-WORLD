// ============================================================
// CONFIGURACIÓN DEL BOT (edita aquí; es lo único que hay que tocar)
// ============================================================

export const CFG = {
  INVEST_EUR: 10,            // importe por defecto de cada compra (€)
  COMMISSION_EUR: 1,         // comisión por operación (€). Trade Republic: 1 €
  MAX_FEE_PCT: 5,            // si la comisión supera este % del importe, se advierte (o se omite)
  FEE_POLICY: "warn" as "warn" | "skip", // "warn": avisa con advertencia · "skip": no avisa de compras caras
  MIN_GAIN_PCT: 0,           // ganancia NETA mínima (tras comisiones) para avisar de VENDER por señal
  TAKE_PROFIT_PCT: 30,       // aviso de "objetivo alcanzado" (ganancia bruta). 0 = desactivado
  LOSS_ALERT_PCT: 10,        // primer aviso informativo de pérdida (bruta)
  LOSS_STEP_PCT: 10,         // nuevos avisos cada X % adicional de caída (-20 %, -30 %...)
  CONFIRMATIONS: 2,          // revisiones seguidas que debe repetirse un cambio de señal
  AUTO_SIM_CONSTANCIA: false // true = al avisar de compra, anota sola una posición simulada
};

// Activos vigilados: símbolo de la web -> símbolo de Yahoo Finance
export const WATCH: Record<string, { yahoo: string; name: string; isin: string }> = {
  SAN:  { yahoo: "SAN.MC",  name: "Banco Santander", isin: "ES0113900J37" },
  IBE:  { yahoo: "IBE.MC",  name: "Iberdrola", isin: "ES0144580Y14" },
  ITX:  { yahoo: "ITX.MC",  name: "Inditex", isin: "ES0148396007" },
  AAPL: { yahoo: "AAPL",    name: "Apple", isin: "US0378331005" },
  NVDA: { yahoo: "NVDA",    name: "NVIDIA", isin: "US67066G1040" },
  MSFT: { yahoo: "MSFT",    name: "Microsoft", isin: "US5949181045" },
  ASML: { yahoo: "ASML.AS", name: "ASML", isin: "NL0010273215" },
  SAP:  { yahoo: "SAP.DE",  name: "SAP", isin: "DE0007164600" },
  AIR:  { yahoo: "AIR.PA",  name: "Airbus", isin: "NL0000235190" },
  IWDA: { yahoo: "IWDA.AS", name: "iShares Core MSCI World", isin: "IE00B4L5Y983" }
};
export const FX_SYMBOL = { key: "EURUSD", yahoo: "EURUSD=X" };
