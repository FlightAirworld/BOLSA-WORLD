// Reglas puras de la estrategia escalonada de criptomonedas (EUR).
export const CRYPTO_TIERS = [
  { rule: "dip20", pct: 20, weight: 0.40 },
  { rule: "dip25", pct: 25, weight: 0.30 },
  { rule: "dip30", pct: 30, weight: 0.30 },
] as const;

export function eligibleCryptoTiers(
  price: number,
  referenceHigh: number,
  boughtRules: Iterable<string>,
) {
  const bought = new Set(boughtRules);
  if (!(price > 0) || !(referenceHigh > 0)) return [];
  return CRYPTO_TIERS.filter((tier) =>
    !bought.has(tier.rule) && price <= referenceHigh * (1 - tier.pct / 100)
  );
}

export function weightedAveragePosition(
  lots: Array<{ eur: number | string; volume: number | string }>,
) {
  const cost = lots.reduce((sum, lot) => sum + Number(lot.eur || 0), 0);
  const volume = lots.reduce((sum, lot) => sum + Number(lot.volume || 0), 0);
  return { cost, volume, average: volume > 0 ? cost / volume : 0 };
}
