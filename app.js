const DEMO=[
 {s:"SAN",n:"Banco Santander",m:"España",p:7.12,c:0.84,cur:"€",td:"SAN"},
 {s:"IBE",n:"Iberdrola",m:"España",p:15.42,c:0.42,cur:"€",td:"IBE"},
 {s:"ITX",n:"Inditex",m:"España",p:49.80,c:-0.31,cur:"€",td:"ITX"},
 {s:"AAPL",n:"Apple",m:"Estados Unidos",p:228.50,c:1.12,cur:"$",td:"AAPL"},
 {s:"NVDA",n:"NVIDIA",m:"Estados Unidos",p:181.20,c:2.24,cur:"$",td:"NVDA"},
 {s:"MSFT",n:"Microsoft",m:"Estados Unidos",p:472.10,c:-0.55,cur:"$",td:"MSFT"},
 {s:"ASML",n:"ASML",m:"Europa",p:718.00,c:0.73,cur:"€",td:"ASML"},
 {s:"SAP",n:"SAP",m:"Europa",p:252.40,c:0.28,cur:"€",td:"SAP"},
 {s:"AIR",n:"Airbus",m:"Europa",p:168.30,c:-0.18,cur:"€",td:"AIR"},
 {s:"BTC",n:"Bitcoin",m:"Cripto",p:86500,c:1.8,cur:"$",cg:"bitcoin"},
 {s:"ETH",n:"Ethereum",m:"Cripto",p:2940,c:-0.6,cur:"$",cg:"ethereum"},
 {s:"SOL",n:"Solana",m:"Cripto",p:142,c:2.1,cur:"$",cg:"solana"}
];
const KEY="bolsaworld_v2_state", APIKEY="bolsaworld_v2_twelvedata";
let state=JSON.parse(localStorage.getItem(KEY)||"null")||{cash:10000,holdings:{},alerts:[],history:[]};
let assets=DEMO.map(x=>({...x,source:"Demo"})),market="Todos",trade=null;
const $=id=>document.getElementById(id);
const money=(n,cur="€")=>new Intl.NumberFormat("es-ES",{style:"currency",currency:cur==="€"?"EUR":"USD",maximumFractionDigits:2}).format(n);
const fmt=(n,d=2)=>new Intl.NumberFormat("es-ES",{maximumFractionDigits:d}).format(n);
function save(){localStorage.setItem(KEY,JSON.stringify(state))}
function toast(s){$("toast").textContent=s;$("toast").classList.add("show");setTimeout(()=>$("toast").classList.remove("show"),2400)}
function find(s){return assets.find(a=>a.s===s)}
function render(){
 $("cash").textContent=money(state.cash);$("cashHero").textContent=money(state.cash);
 let value=0,pl=0;Object.entries(state.holdings).forEach(([s,h])=>{let a=find(s);if(a){value+=h.units*a.p;pl+=(a.p-h.avg)*h.units}});
 $("portfolio").textContent=money(value);$("unrealized").textContent=money(pl);$("return").textContent=fmt(state.cash+value-10000,2)+" %";
 $("marketRows").innerHTML=assets.filter(a=>market==="Todos"||a.m===market).map(a=>`<tr><td class="asset">${a.s}<small>${a.n}</small></td><td>${a.m}</td><td>${money(a.p,a.cur)}</td><td class="${a.c>=0?"positive":"negative"}">${a.c>=0?"+":""}${fmt(a.c)}%</td><td><span class="tiny">${a.source}</span></td><td><button class="tradebtn" data-buy="${a.s}">Comprar</button><button class="tradebtn sell" data-sell="${a.s}">Vender</button></td></tr>`).join("");
 $("portfolioRows").innerHTML=Object.entries(state.holdings).filter(([s,h])=>h.units>0).map(([s,h])=>{let a=find(s);return a?`<tr><td class="asset">${s}<small>${a.n}</small></td><td>${fmt(h.units,6)}</td><td>${money(h.avg,a.cur)}</td><td>${money(h.units*a.p,a.cur)}</td><td class="${a.p>=h.avg?"positive":"negative"}">${money((a.p-h.avg)*h.units,a.cur)}</td></tr>`:""}).join("")||`<tr><td colspan="5" class="muted">Todavía no tienes activos en cartera.</td></tr>`;
 $("signalCards").innerHTML=assets.map(a=>{let type=a.c>=1.5?"buy":a.c<=-1.5?"sell":"neutral",label=type==="buy"?"Tendencia positiva":type==="sell"?"Presión bajista":"Sin señal clara";return `<article class="signal"><h3>${a.s} · ${a.n}</h3><span class="badge ${type}">${label}</span><p class="muted tiny">Variación observada: ${a.c>=0?"+":""}${fmt(a.c)}% · ${money(a.p,a.cur)}</p><button class="tradebtn" data-buy="${a.s}">Practicar compra</button></article>`}).join("");
 $("alertSymbol").innerHTML=assets.map(a=>`<option value="${a.s}">${a.s} · ${a.n}</option>`).join("");
 $("alertList").innerHTML=state.alerts.map(x=>`<div class="list-item"><div><b>${x.s}</b><small>${x.dir==="above"?"Por encima de":"Por debajo de"} ${fmt(x.price)} · ${x.hit?"Activada":"Pendiente"}</small></div><button data-delalert="${x.id}">Eliminar</button></div>`).join("")||`<div class="empty">Todavía no has creado alertas.</div>`;
 $("historyList").innerHTML=state.history.slice(0,30).map(x=>`<div class="list-item"><div><b>${x.title}</b><small>${x.detail}</small></div><small>${x.date}</small></div>`).join("")||`<div class="empty">Todavía no hay actividad.</div>`;
 $("connection").textContent=assets.some(a=>a.source!=="Demo")?"● Datos externos conectados":"● Modo mixto · demostración";
}
function log(title,detail){state.history.unshift({title,detail,date:new Date().toLocaleString("es-ES")});save()}
function openTrade(s,side){trade={s,side};let a=find(s);$("tradeTitle").textContent=(side==="buy"?"Comprar ":"Vender ")+a.s;$("tradeQuote").textContent=`${a.n} · ${money(a.p,a.cur)} (precio de referencia)`;$("tradeUnits").value=1;calcTotal();$("tradeModal").classList.remove("hidden")}
function calcTotal(){if(!trade)return;let a=find(trade.s),u=Number($("tradeUnits").value)||0;$("tradeTotal").textContent=money(a.p*u,a.cur)}
function executeTrade(){let a=find(trade.s),u=Number($("tradeUnits").value),cost=u*a.p;if(!u||u<=0)return toast("Introduce unidades válidas");let h=state.holdings[trade.s]||{units:0,avg:a.p};if(trade.side==="buy"){if(state.cash<cost)return toast("Saldo virtual insuficiente");h.avg=(h.avg*h.units+cost)/(h.units+u);h.units+=u;state.cash-=cost;log("Compra simulada",`${u} ${a.s} · ${money(cost,a.cur)}`)}else{if(h.units<u)return toast("No tienes tantas unidades");h.units-=u;state.cash+=cost;log("Venta simulada",`${u} ${a.s} · ${money(cost,a.cur)}`)}state.holdings[trade.s]=h;save();$("tradeModal").classList.add("hidden");render();toast("Operación simulada realizada")}
async function refresh(){let key=localStorage.getItem(APIKEY);let successes=0;
 if(key){for(let a of assets.filter(x=>x.td)){try{let r=await fetch(`https://api.twelvedata.com/quote?symbol=${encodeURIComponent(a.td)}&apikey=${encodeURIComponent(key)}`);let j=await r.json();if(j.close&&Number(j.close)>0){a.p=Number(j.close);a.c=Number(j.percent_change)||a.c;a.source="Twelve Data";successes++}}catch(e){}}}
 try{let ids=assets.filter(a=>a.cg).map(a=>a.cg).join(",");let r=await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true`);let j=await r.json();assets.filter(a=>a.cg).forEach(a=>{if(j[a.cg]?.usd){a.p=j[a.cg].usd;a.c=j[a.cg].usd_24h_change||a.c;a.source="CoinGecko";successes++}})}catch(e){}
 $("updated").textContent=`Última consulta: ${new Date().toLocaleString("es-ES")}. ${successes?successes+" activos recibidos de fuentes externas.":"Sin respuesta externa: se mantienen valores demostrativos."}`;
 checkAlerts();render();toast(successes?"Datos externos actualizados":"No hubo respuesta externa; se mantienen datos demo");
}
function checkAlerts(){state.alerts.forEach(x=>{let a=find(x.s);if(a&&!x.hit&&((x.dir==="above"&&a.p>=x.price)||(x.dir==="below"&&a.p<=x.price))){x.hit=true;log("Alerta activada",`${a.s} alcanzó ${money(a.p,a.cur)}`);toast(`Alerta: ${a.s} alcanzó el objetivo`)}});save()}
document.querySelectorAll(".tab").forEach(b=>b.onclick=()=>{document.querySelectorAll(".tab,.panel").forEach(x=>x.classList.remove("active"));b.classList.add("active");$(b.dataset.tab).classList.add("active")});
document.querySelectorAll(".filter").forEach(b=>b.onclick=()=>{document.querySelectorAll(".filter").forEach(x=>x.classList.remove("active"));b.classList.add("active");market=b.dataset.market;render()});
document.addEventListener("click",e=>{let b=e.target.closest("[data-buy],[data-sell],[data-delalert]");if(!b)return;if(b.dataset.buy)openTrade(b.dataset.buy,"buy");if(b.dataset.sell)openTrade(b.dataset.sell,"sell");if(b.dataset.delalert){state.alerts=state.alerts.filter(x=>x.id!==b.dataset.delalert);save();render()}});
$("tradeUnits").oninput=calcTotal;$("confirmTrade").onclick=executeTrade;$("closeTrade").onclick=$("cancelTrade").onclick=()=>$("tradeModal").classList.add("hidden");
$("alertForm").onsubmit=e=>{e.preventDefault();state.alerts.push({id:crypto.randomUUID(),s:$("alertSymbol").value,dir:$("alertDirection").value,price:Number($("alertPrice").value),hit:false});log("Nueva alerta",`${$("alertSymbol").value} · ${fmt(Number($("alertPrice").value))}`);save();render();e.target.reset();toast("Alerta creada")};
$("refreshBtn").onclick=refresh;$("settingsBtn").onclick=()=>$("settingsModal").classList.remove("hidden");$("closeSettings").onclick=()=>$("settingsModal").classList.add("hidden");
$("saveSettings").onclick=()=>{let k=$("apiKey").value.trim();if(k)localStorage.setItem(APIKEY,k);else localStorage.removeItem(APIKEY);$("settingsModal").classList.add("hidden");refresh()};
$("removeKey").onclick=()=>{localStorage.removeItem(APIKEY);$("apiKey").value="";toast("Clave eliminada de este navegador")};
$("resetBtn").onclick=()=>{if(confirm("¿Reiniciar el saldo, cartera, alertas e historial de simulación?")){state={cash:10000,holdings:{},alerts:[],history:[]};save();render();toast("Simulación reiniciada")}};
render();refresh();
