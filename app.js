const DEMO=[
 {s:"SAN",n:"Banco Santander",m:"España",p:null,c:null,indicators:null,cur:"€"},
 {s:"IBE",n:"Iberdrola",m:"España",p:null,c:null,indicators:null,cur:"€"},
 {s:"ITX",n:"Inditex",m:"España",p:null,c:null,indicators:null,cur:"€"},
 {s:"AAPL",n:"Apple",m:"Estados Unidos",p:null,c:null,indicators:null,cur:"$"},
 {s:"NVDA",n:"NVIDIA",m:"Estados Unidos",p:null,c:null,indicators:null,cur:"$"},
 {s:"MSFT",n:"Microsoft",m:"Estados Unidos",p:null,c:null,indicators:null,cur:"$"},
 {s:"ASML",n:"ASML",m:"Europa",p:null,c:null,indicators:null,cur:"€"},
 {s:"SAP",n:"SAP",m:"Europa",p:null,c:null,indicators:null,cur:"€"},
 {s:"AIR",n:"Airbus",m:"Europa",p:null,c:null,indicators:null,cur:"€"},
 {s:"IWDA",n:"iShares Core MSCI World",m:"Europa",p:null,c:null,indicators:null,cur:"€"},
 {s:"BTC",n:"Bitcoin",m:"Cripto",p:null,c:null,indicators:null,cur:"$",cg:"bitcoin"},
 {s:"ETH",n:"Ethereum",m:"Cripto",p:null,c:null,indicators:null,cur:"$",cg:"ethereum"},
 {s:"SOL",n:"Solana",m:"Cripto",p:null,c:null,indicators:null,cur:"$",cg:"solana"}
];

const SUPABASE_URL="https://fhdhylystuhpzifxorer.supabase.co";
const SUPABASE_PUBLISHABLE_KEY="sb_publishable_Dab2BZ5toUqH5e1WCxTJJA_ooiMJQ1o";
const KEY="bolsaworld_v2_state";
let state=JSON.parse(localStorage.getItem(KEY)||"null")||{cash:10000,holdings:{},alerts:[],history:[]};
let assets=DEMO.map(x=>({...x,source:"Sin datos",updatedAt:null,error:null})),market="Todos",trade=null;
const $=id=>document.getElementById(id);
const signalHost=$("signalCards");
if(signalHost&&!$("allocationPlan")){
 const planHost=document.createElement("div");
 planHost.id="allocationPlan";
 signalHost.insertAdjacentElement("afterend",planHost);
}

const money=(n,cur="€")=>n===null||n===undefined||!Number.isFinite(Number(n))?"—":new Intl.NumberFormat("es-ES",{style:"currency",currency:cur==="€"?"EUR":"USD",maximumFractionDigits:2}).format(n);
const fmt=(n,d=2)=>new Intl.NumberFormat("es-ES",{maximumFractionDigits:d}).format(n);
function save(){localStorage.setItem(KEY,JSON.stringify(state))}
function toast(s){$("toast").textContent=s;$("toast").classList.add("show");setTimeout(()=>$("toast").classList.remove("show"),2400)}
function find(s){return assets.find(a=>a.s===s)}
function log(title,detail){state.history.unshift({title,detail,date:new Date().toLocaleString("es-ES")});save()}

function emaSeries(values,period){
 if(values.length<period)return [];
 const k=2/(period+1),out=[];
 let prev=values.slice(0,period).reduce((a,b)=>a+b,0)/period;
 out.push(prev);
 for(let i=period;i<values.length;i++){prev=values[i]*k+prev*(1-k);out.push(prev)}
 return out;
}
function calculateIndicators(closes){
 if(!Array.isArray(closes)||closes.length<35)return null;
 const values=closes.map(Number);
 if(values.some(v=>!Number.isFinite(v)||v<=0))return null;
 const changes=values.slice(1).map((v,i)=>v-values[i]);
 const gains=changes.map(v=>Math.max(v,0)),losses=changes.map(v=>Math.max(-v,0));
 let avgGain=gains.slice(0,14).reduce((a,b)=>a+b,0)/14;
 let avgLoss=losses.slice(0,14).reduce((a,b)=>a+b,0)/14;
 let rsi=avgLoss===0?100:100-(100/(1+avgGain/avgLoss));
 for(let i=14;i<gains.length;i++){
  avgGain=(avgGain*13+gains[i])/14;avgLoss=(avgLoss*13+losses[i])/14;
  rsi=avgLoss===0?100:100-(100/(1+avgGain/avgLoss));
 }
 const e12=emaSeries(values,12),e26=emaSeries(values,26);
 if(!e12.length||!e26.length)return null;
 const macd=[],o12=values.length-e12.length,o26=values.length-e26.length,start=Math.max(o12,o26);
 for(let i=start;i<values.length;i++)macd.push(e12[i-o12]-e26[i-o26]);
 const sig=emaSeries(macd,9);if(!sig.length)return null;
 const macdValue=macd.at(-1),signalValue=sig.at(-1),sma20=values.slice(-20).reduce((a,b)=>a+b,0)/20,price=values.at(-1);
 let signal="hold",reason="Los indicadores no muestran una coincidencia suficiente.";
 if(price>sma20&&macdValue>signalValue&&rsi>=50&&rsi<70){signal="buy";reason="Precio sobre SMA20, MACD por encima de su señal y RSI entre 50 y 70."}
 else if(price<sma20&&macdValue<signalValue&&rsi<50){signal="sell";reason="Precio bajo SMA20, MACD por debajo de su señal y RSI inferior a 50."}
 else if(rsi>=70){reason="RSI en zona de sobrecompra; evitar una compra automática."}
 return {rsi,macd:macdValue,macdSignal:signalValue,sma20,signal,reason,samples:values.length};
}

function render(){
 $("cash").textContent=money(state.cash);$("cashHero").textContent=money(state.cash);
 let value=0,pl=0;
 Object.entries(state.holdings).forEach(([s,h])=>{const a=find(s);if(a&&Number.isFinite(a.p)){value+=h.units*a.p;pl+=(a.p-h.avg)*h.units}});
 $("portfolio").textContent=money(value);$("unrealized").textContent=money(pl);
 $("return").textContent=fmt(((state.cash+value-10000)/10000)*100,2)+" %";
 $("marketRows").innerHTML=assets.filter(a=>market==="Todos"||a.m===market).map(a=>`<tr><td class="asset">${a.s}<small>${a.n}</small></td><td>${a.m}</td><td>${money(a.p,a.cur)}</td><td class="${Number.isFinite(a.c)?(a.c>=0?"positive":"negative"):""}">${Number.isFinite(a.c)?(a.c>=0?"+":"")+fmt(a.c)+"%":"—"}</td><td><span class="tiny">${a.source}</span>${a.updatedAt?`<small class="tiny muted">${a.updatedAt}</small>`:a.error?`<small class="tiny muted">${a.error}</small>`:""}</td><td><button class="tradebtn" data-buy="${a.s}" ${!Number.isFinite(a.p)?"disabled":""}>Comprar</button><button class="tradebtn sell" data-sell="${a.s}" ${!Number.isFinite(a.p)?"disabled":""}>Vender</button></td></tr>`).join("");
 $("portfolioRows").innerHTML=Object.entries(state.holdings).filter(([s,h])=>h.units>0).map(([s,h])=>{const a=find(s);return a?`<tr><td class="asset">${s}<small>${a.n}</small></td><td>${fmt(h.units,6)}</td><td>${money(h.avg,a.cur)}</td><td>${money(h.units*a.p,a.cur)}</td><td class="${a.p>=h.avg?"positive":"negative"}">${money((a.p-h.avg)*h.units,a.cur)}</td></tr>`:""}).join("")||`<tr><td colspan="5" class="muted">Todavía no tienes activos en cartera.</td></tr>`;
 $("signalCards").innerHTML=assets.map(a=>{
  const ind=a.indicators,valid=ind&&Number.isFinite(a.p),type=!valid?"neutral":ind.signal==="buy"?"buy":ind.signal==="sell"?"sell":"neutral";
  const label=!valid?"Esperando historial suficiente":type==="buy"?"POSIBLE COMPRA":type==="sell"?"POSIBLE VENTA":"MANTENER";
  return `<article class="signal"><h3>${a.s} · ${a.n}</h3><span class="badge ${type}">${label}</span><p class="muted tiny">${valid?ind.reason:"No hay suficientes velas diarias verificadas para calcular RSI, MACD y SMA20."}</p><div class="signal-metrics"><span>RSI(14): <b>${valid?fmt(ind.rsi,1):"—"}</b></span><span>MACD: <b>${valid?fmt(ind.macd,3):"—"}</b></span><span>SMA(20): <b>${valid?money(ind.sma20,a.cur):"—"}</b></span></div><p class="muted tiny">${valid?`${ind.samples} cierres diarios · ${money(a.p,a.cur)}`:"La señal aparecerá cuando haya historial suficiente."}</p><button class="tradebtn" data-buy="${a.s}" ${!valid||type!=="buy"?"disabled":""}>Practicar compra</button><button class="tradebtn sell" data-sell="${a.s}" ${!valid||type!=="sell"?"disabled":""}>Practicar venta</button></article>`;
 }).join("");
 $("alertSymbol").innerHTML=assets.map(a=>`<option value="${a.s}">${a.s} · ${a.n}</option>`).join("");
 $("alertList").innerHTML=state.alerts.map(x=>`<div class="list-item"><div><b>${x.s}</b><small>${x.dir==="above"?"Por encima de":"Por debajo de"} ${fmt(x.price)} · ${x.hit?"Activada":"Pendiente"}</small></div><button data-delalert="${x.id}">Eliminar</button></div>`).join("")||`<div class="empty">Todavía no has creado alertas.</div>`;
 $("historyList").innerHTML=state.history.slice(0,30).map(x=>`<div class="list-item"><div><b>${x.title}</b><small>${x.detail}</small></div><small>${x.date}</small></div>`).join("")||`<div class="empty">Todavía no hay actividad.</div>`;
 renderAllocationPlan();
 const strategyCards=document.querySelectorAll("#strategy .strategy-stat");
 const strategyValues=[money(REAL_BUDGET_EUR),money(REAL_BUDGET_EUR*CASH_RESERVE_RATE),money(REAL_BUDGET_EUR*(1-CASH_RESERVE_RATE)),"Varios meses"];
 const strategyLabels=["CAPITAL DE REFERENCIA","RESERVA EN EFECTIVO (20 %)","PRESUPUESTO PARA OPORTUNIDADES (80 %)","HORIZONTE"];
 strategyCards.forEach((card,i)=>{if(strategyLabels[i])card.querySelector("span").textContent=strategyLabels[i];if(strategyValues[i])card.querySelector("b").textContent=strategyValues[i];});
 const live=assets.filter(a=>["Supabase · Twelve Data","CoinGecko"].includes(a.source)&&Number.isFinite(a.p)).length;
 $("connection").textContent=live?`● Datos externos: ${live}/${assets.length} activos`:"● Esperando datos externos";
}

const REAL_BUDGET_EUR=1000;
const CASH_RESERVE_RATE=0.20;
function allocationPlan(){
 const reserve=REAL_BUDGET_EUR*CASH_RESERVE_RATE;
 const investable=REAL_BUDGET_EUR-reserve;
 const opportunities=assets.filter(a=>a.m!=="Cripto"&&a.indicators?.signal==="buy"&&Number.isFinite(a.p))
   .sort((a,b)=>(a.indicators.rsi||100)-(b.indicators.rsi||100));
 const perAsset=opportunities.length?investable/opportunities.length:0;
 return {reserve,investable,opportunities,perAsset};
}
function renderAllocationPlan(){
 const host=$("allocationPlan");
 if(!host)return;
 const plan=allocationPlan();
 host.innerHTML=`
 <div class="strategy-callout" style="margin:18px 0">
  <span class="pill">PRESUPUESTO REAL ORIENTATIVO · NO CONECTADO A TU BANCO</span>
  <div class="strategy-grid" style="margin-top:14px">
   <article class="strategy-stat"><span>CAPITAL DE REFERENCIA</span><b>${money(REAL_BUDGET_EUR)}</b></article>
   <article class="strategy-stat"><span>RESERVA EN EFECTIVO (20 %)</span><b>${money(plan.reserve)}</b></article>
   <article class="strategy-stat"><span>PARA OPORTUNIDADES (80 %)</span><b>${money(plan.investable)}</b></article>
   <article class="strategy-stat"><span>OPORTUNIDADES DETECTADAS</span><b>${plan.opportunities.length}</b></article>
  </div>
  ${plan.opportunities.length?`
   <p class="muted tiny">Reparto igualitario entre las señales de posible compra con datos suficientes. Importes orientativos en euros; no calculan unidades ni incluyen cambio de divisa, comisiones o spread.</p>
   <div class="table-wrap"><table><thead><tr><th>ACTIVO</th><th>SEÑAL</th><th>ASIGNACIÓN ORIENTATIVA</th></tr></thead><tbody>
   ${plan.opportunities.map(a=>`<tr><td class="asset">${a.s}<small>${a.n}</small></td><td><span class="badge buy">POSIBLE COMPRA</span></td><td><b>${money(plan.perAsset)}</b></td></tr>`).join("")}
   </tbody></table></div>`:`<p class="muted">Ahora mismo no hay señales de posible compra confirmadas con datos suficientes. Los ${money(plan.investable)} quedan sin asignar y los ${money(plan.reserve)} permanecen como reserva.</p>`}
  <p class="tiny muted">La distribución es una simulación de presupuesto, no una orden ni una recomendación personalizada. Comprueba el activo, precio, divisa, costes y riesgo en Trade Republic antes de decidir.</p>
  <button id="enableBuyNotifications" class="outline" type="button">Activar avisos de posibles compras</button>
  <span id="notificationStatus" class="tiny muted">${("Notification" in window && Notification.permission==="granted")?"Avisos del navegador activados":("Notification" in window && Notification.permission==="denied")?"Avisos bloqueados en el navegador":"Los avisos del navegador requieren tu permiso"}</span>
 </div>`;
 const btn=$("enableBuyNotifications");
 if(btn)btn.onclick=async()=>{
  if(!("Notification" in window)){toast("Este navegador no admite notificaciones");return}
  const permission=await Notification.requestPermission();
  $("notificationStatus").textContent=permission==="granted"?"Avisos del navegador activados": "Permiso de notificaciones no concedido";
  toast(permission==="granted"?"Avisos activados":"No se activaron los avisos");
 };
}
function notifyBuySignals(){
 const buys=assets.filter(a=>a.m!=="Cripto"&&a.indicators?.signal==="buy"&&Number.isFinite(a.p));
 const today=new Date().toISOString().slice(0,10);
 state.buyNotices=state.buyNotices||{};
 buys.forEach(a=>{
  if(state.buyNotices[a.s]===today)return;
  state.buyNotices[a.s]=today;
  const message=`${a.s}: posible compra según los indicadores. Precio de referencia ${money(a.p,a.cur)}. Comprueba la operación manualmente.`;
  log("Aviso de posible compra",message);
  if("Notification" in window && Notification.permission==="granted"){
   try{new Notification(`BOLSA-WORLD · ${a.s}`,{body:message,tag:`buy-${a.s}-${today}`})}catch(e){}
  }
 });
 save();
}

const MARKET_CACHE_KEY="bolsaworld_market_cache_v1";
const MARKET_SYMBOLS=["AAPL","NVDA","MSFT","IWDA","SAN","IBE","ITX","ASML","SAP","AIR"];

function applyMarketResults(results){
 for(const [symbol,result] of Object.entries(results||{})){
  const asset=find(symbol);if(!asset)continue;
  if(!result?.ok||!Array.isArray(result.values)){asset.error=result?.error||"Datos no disponibles";continue}
  const rows=result.values,closes=rows.map(x=>Number(x.close)).filter(v=>Number.isFinite(v)&&v>0);
  if(closes.length<35){asset.error="Historial diario insuficiente";continue}
  const price=closes.at(-1),previous=closes.at(-2),ind=calculateIndicators(closes);
  if(!ind){asset.error="No se pudieron calcular los indicadores";continue}
  asset.p=price;asset.c=previous>0?((price-previous)/previous)*100:null;asset.indicators=ind;
  asset.source="Supabase · Twelve Data";asset.updatedAt=rows.at(-1).datetime||new Date().toLocaleString("es-ES");asset.error=null;
 }
}

async function requestMarketBatch(symbols){
 const response=await fetch(`${SUPABASE_URL}/functions/v1/market-data`,{
  method:"POST",
  headers:{"Content-Type":"application/json","apikey":SUPABASE_PUBLISHABLE_KEY},
  body:JSON.stringify({symbols})
 });
 const data=await response.json();
 if(!response.ok)throw new Error(data.error||`Supabase HTTP ${response.status}`);
 return data.results||{};
}

function finishMarketRefresh(){
 const actual=assets.filter(a=>Number.isFinite(a.p)&&["Supabase · Twelve Data","CoinGecko"].includes(a.source)).length;
 $("updated").textContent=`Consulta ${new Date().toLocaleString("es-ES")}: ${actual} activos con cotización externa recibida. Los demás muestran «—» porque no hay datos verificados.`;
 checkAlerts();notifyBuySignals();render();
}

let marketRemainderScheduled=false;
function scheduleMarketRemainder(symbols,wait){
 if(marketRemainderScheduled||!symbols.length)return;
 marketRemainderScheduled=true;
 setTimeout(()=>{marketRemainderScheduled=false;refreshRemaining(symbols)},wait);
}

async function refreshRemaining(symbols){
 if(!symbols.length)return;
 try{
  const results=await requestMarketBatch(symbols);
  applyMarketResults(results);
  let cache={};try{cache=JSON.parse(localStorage.getItem(MARKET_CACHE_KEY)||"{}")}catch{}
  cache.results={...(cache.results||{}),...results};cache.nextSymbols=[];
  cache.updatedAt=Date.now();localStorage.setItem(MARKET_CACHE_KEY,JSON.stringify(cache));
 }catch(error){
  symbols.forEach(s=>{const a=find(s);if(a)a.error=error.message||"Error de conexión"});
 }
 finishMarketRefresh();
}

async function refresh(){
 const coins=assets.filter(a=>a.cg);
 try{
  const ids=coins.map(a=>a.cg).join(",");
  const response=await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=usd&include_24hr_change=true`);
  if(!response.ok)throw new Error(`CoinGecko HTTP ${response.status}`);
  const data=await response.json();
  coins.forEach(a=>{const q=data[a.cg],price=Number(q?.usd);if(Number.isFinite(price)&&price>0){a.p=price;a.c=Number.isFinite(Number(q.usd_24h_change))?Number(q.usd_24h_change):null;a.source="CoinGecko";a.updatedAt=new Date().toLocaleString("es-ES");a.error=null}else{a.error="Cotización no disponible"}});
 }catch(error){coins.forEach(a=>a.error=error.message||"CoinGecko no disponible")}

 let cache={};try{cache=JSON.parse(localStorage.getItem(MARKET_CACHE_KEY)||"{}")}catch{}
 const age=Date.now()-(Number(cache.updatedAt)||0);
 if(cache.results&&age<65000){
  applyMarketResults(cache.results);
  if(Array.isArray(cache.nextSymbols)&&cache.nextSymbols.length){
   const wait=Math.max(1000,65000-age);
   $("updated").textContent="Datos parciales en caché; completando el resto de activos en el siguiente minuto.";
   render();
   scheduleMarketRemainder(cache.nextSymbols,wait);
   return;
  }
  finishMarketRefresh();return;
 }

 assets.filter(a=>!a.cg).forEach(a=>{a.p=null;a.c=null;a.indicators=null;a.source="Sin datos";a.updatedAt=null;a.error=null});
 const firstBatch=MARKET_SYMBOLS.slice(0,7),remaining=MARKET_SYMBOLS.slice(7);
 try{
  const results=await requestMarketBatch(firstBatch);
  applyMarketResults(results);
  cache={updatedAt:Date.now(),results,nextSymbols:remaining};
  localStorage.setItem(MARKET_CACHE_KEY,JSON.stringify(cache));
  finishMarketRefresh();
  if(remaining.length){
   $("updated").textContent+=" El resto de acciones se consultará tras el reinicio del límite de créditos (aprox. 1 minuto).";
   scheduleMarketRemainder(remaining,65000);
  }
 }catch(error){
  firstBatch.forEach(s=>{const a=find(s);if(a)a.error=error.message||"Error de conexión"});
  cache={updatedAt:Date.now(),results:{},nextSymbols:MARKET_SYMBOLS};
  localStorage.setItem(MARKET_CACHE_KEY,JSON.stringify(cache));
  finishMarketRefresh();
  $("updated").textContent="Twelve Data ha limitado las consultas. Se volverá a intentar tras esperar un minuto.";
  scheduleMarketRemainder(MARKET_SYMBOLS,65000);
 }
 toast("Consulta de mercados iniciada");
}
function checkAlerts(){
 state.alerts.forEach(x=>{const a=find(x.s);if(a&&Number.isFinite(a.p)&&!x.hit&&((x.dir==="above"&&a.p>=x.price)||(x.dir==="below"&&a.p<=x.price))){x.hit=true;log("Alerta activada",`${a.s} alcanzó ${money(a.p,a.cur)}`);toast(`Alerta: ${a.s} alcanzó el objetivo`)}});
 save();
}
function openTrade(s,side){
 const a=find(s);if(!a||!Number.isFinite(a.p))return toast("No hay cotización externa disponible");
 trade={s,side};$("tradeTitle").textContent=(side==="buy"?"Comprar ":"Vender ")+a.s;$("tradeQuote").textContent=`${a.n} · ${money(a.p,a.cur)} (precio de referencia)`;$("tradeUnits").value=1;calcTotal();$("tradeModal").classList.remove("hidden");
}
function calcTotal(){if(!trade)return;const a=find(trade.s),u=Number($("tradeUnits").value)||0;$("tradeTotal").textContent=money(a.p*u,a.cur)}
function executeTrade(){
 const a=find(trade.s);if(!a||!Number.isFinite(a.p))return toast("Cotización no disponible");
 const u=Number($("tradeUnits").value),cost=u*a.p;if(!u||u<=0)return toast("Introduce unidades válidas");
 const h=state.holdings[trade.s]||{units:0,avg:a.p};
 if(trade.side==="buy"){if(state.cash<cost)return toast("Saldo virtual insuficiente");h.avg=(h.avg*h.units+cost)/(h.units+u);h.units+=u;state.cash-=cost;log("Compra simulada",`${u} ${a.s} · ${money(cost,a.cur)}`)}
 else{if(h.units<u)return toast("No tienes tantas unidades");h.units-=u;state.cash+=cost;log("Venta simulada",`${u} ${a.s} · ${money(cost,a.cur)}`)}
 state.holdings[trade.s]=h;save();$("tradeModal").classList.add("hidden");render();toast("Operación simulada realizada");
}

document.querySelectorAll(".tab").forEach(b=>b.onclick=()=>{document.querySelectorAll(".tab,.panel").forEach(x=>x.classList.remove("active"));b.classList.add("active");$(b.dataset.tab).classList.add("active")});
document.querySelectorAll(".filter").forEach(b=>b.onclick=()=>{document.querySelectorAll(".filter").forEach(x=>x.classList.remove("active"));b.classList.add("active");market=b.dataset.market;render()});
document.addEventListener("click",e=>{const b=e.target.closest("[data-buy],[data-sell],[data-delalert]");if(!b)return;if(b.dataset.buy)openTrade(b.dataset.buy,"buy");if(b.dataset.sell)openTrade(b.dataset.sell,"sell");if(b.dataset.delalert){state.alerts=state.alerts.filter(x=>x.id!==b.dataset.delalert);save();render()}});
$("tradeUnits").oninput=calcTotal;$("confirmTrade").onclick=executeTrade;$("closeTrade").onclick=$("cancelTrade").onclick=()=>$("tradeModal").classList.add("hidden");
$("alertForm").onsubmit=e=>{e.preventDefault();state.alerts.push({id:crypto.randomUUID(),s:$("alertSymbol").value,dir:$("alertDirection").value,price:Number($("alertPrice").value),hit:false});log("Nueva alerta",`${$("alertSymbol").value} · ${fmt(Number($("alertPrice").value))}`);save();render();e.target.reset();toast("Alerta creada")};
$("refreshBtn").onclick=refresh;
$("settingsBtn").onclick=()=>$("settingsModal").classList.remove("hidden");
$("closeSettings").onclick=()=>$("settingsModal").classList.add("hidden");
$("closeSettingsInfo").onclick=()=>$("settingsModal").classList.add("hidden");
$("resetBtn").onclick=()=>{if(confirm("¿Reiniciar el saldo, cartera, alertas e historial de simulación?")){state={cash:10000,holdings:{},alerts:[],history:[]};save();render();toast("Simulación reiniciada")}};
render();refresh();
