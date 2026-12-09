"use strict";
// BOLSA-WORLD · Muestra el nombre real de cada moneda (Dogecoin, ApeCoin…) en las tablas
// «Resultado por compra» y «Ventas cerradas», con el código pequeño debajo.
// Solo cambia lo que se ve en pantalla: no toca datos, órdenes ni cálculos.
// Si una moneda no está en la lista, se deja el código tal cual (nunca se inventa un nombre).
(function () {
  // Código de Kraken -> [nombre, código que se muestra]. Kraken usa XBT para Bitcoin y XDG para Dogecoin.
  const COINS = {
    XBT: ["Bitcoin", "BTC"], XDG: ["Dogecoin", "DOGE"],
    ETH: ["Ethereum"], SOL: ["Solana"], XRP: ["XRP"], ADA: ["Cardano"], BNB: ["BNB"], TRX: ["Tron"],
    DOT: ["Polkadot"], LINK: ["Chainlink"], LTC: ["Litecoin"], AVAX: ["Avalanche"], ATOM: ["Cosmos"],
    UNI: ["Uniswap"], XLM: ["Stellar"], BCH: ["Bitcoin Cash"], NEAR: ["NEAR Protocol"], ALGO: ["Algorand"],
    FIL: ["Filecoin"], AAVE: ["Aave"], ETC: ["Ethereum Classic"], SUI: ["Sui"], APT: ["Aptos"],
    ARB: ["Arbitrum"], OP: ["Optimism"], INJ: ["Injective"], TON: ["Toncoin"], POL: ["Polygon"],
    HBAR: ["Hedera"], LDO: ["Lido DAO"], GRT: ["The Graph"], MKR: ["Maker"], SAND: ["The Sandbox"],
    MANA: ["Decentraland"], CRV: ["Curve"], COMP: ["Compound"], SNX: ["Synthetix"], KSM: ["Kusama"],
    EGLD: ["MultiversX"], FET: ["Fetch.ai"], RENDER: ["Render"], IMX: ["Immutable"], ENJ: ["Enjin"],
    AXS: ["Axie Infinity"], SEI: ["Sei"], TIA: ["Celestia"], JUP: ["Jupiter"], ENA: ["Ethena"],
    ONDO: ["Ondo"], PEPE: ["Pepe"], APE: ["ApeCoin"], ZEC: ["Zcash"], HYPE: ["Hyperliquid"],
    ARKM: ["Arkham"], ATH: ["Aethir"], AR: ["Arweave"], PAXG: ["PAX Gold"], QNT: ["Quant"],
    STRK: ["Starknet"], TAO: ["Bittensor"], ZRO: ["LayerZero"], KAITO: ["Kaito"], VVV: ["Venice Token"],
    WIN: ["WINkLink"], XDC: ["XDC Network"], ASTER: ["Aster"], WELL: ["Moonwell"], MON: ["Monad"],
    HONEY: ["Hivemapper"], NIGHT: ["Midnight"], FHE: ["Mind Network"]
  };

  function decorate(td) {
    if (td.dataset.coin) return;
    const pair = td.textContent.trim();
    if (!/^[A-Z0-9]+EUR$/.test(pair)) return;
    const code = pair.replace(/EUR$/, "");
    td.dataset.coin = code;
    const coin = COINS[code];
    if (!coin) return; // moneda desconocida: se queda el código de siempre
    const name = document.createElement("span");
    name.textContent = coin[0];
    const small = document.createElement("small");
    small.textContent = coin[1] || code;
    td.replaceChildren(name, small);
    td.title = pair;
  }

  function run(body) { body.querySelectorAll("td.asset").forEach(decorate); }

  function watch(id) {
    const body = document.getElementById(id);
    if (!body) return;
    // Las filas se vuelven a dibujar enteras cada vez que llegan datos nuevos: se repite el cambio.
    new MutationObserver(() => run(body)).observe(body, { childList: true, subtree: true });
    run(body);
  }

  watch("pnlRows");
  watch("pnlSoldRows");

  // Cabecera de las dos tablas: «PAR» -> «MONEDA».
  ["pnlRows", "pnlSoldRows"].forEach((id) => {
    const th = document.getElementById(id)?.closest("table")?.querySelector("thead th:nth-child(2)");
    if (th && th.textContent.trim() === "PAR") th.textContent = "MONEDA";
  });
})();
