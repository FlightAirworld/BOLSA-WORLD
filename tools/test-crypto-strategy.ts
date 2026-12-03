import assert from "node:assert/strict";
import { eligibleCryptoTiers, weightedAveragePosition } from "../supabase/functions/_shared/crypto-strategy.ts";

const high = 100;
assert.deepEqual(eligibleCryptoTiers(81, high, []), []);
assert.deepEqual(eligibleCryptoTiers(80, high, []).map(x => x.rule), ["dip20"]);
assert.deepEqual(eligibleCryptoTiers(75, high, []).map(x => x.rule), ["dip20", "dip25"]);
assert.deepEqual(eligibleCryptoTiers(70, high, []).map(x => x.rule), ["dip20", "dip25", "dip30"]);
assert.deepEqual(eligibleCryptoTiers(70, high, ["dip20"]).map(x => x.rule), ["dip25", "dip30"]);
assert.deepEqual(eligibleCryptoTiers(70, 0, []), []);

const pos = weightedAveragePosition([
  { eur: 40, volume: 0.5 },
  { eur: 30, volume: 0.4 },
  { eur: 30, volume: 0.4285714286 },
]);
assert.equal(pos.cost, 100);
assert.ok(Math.abs(pos.average - 75.2688) < 0.01);
assert.equal(weightedAveragePosition([]).average, 0);

console.log("Estrategia cripto: todas las pruebas OK");
