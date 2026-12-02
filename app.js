const DEMO=[
 {s:"SAN",isin:"ES0113900J37",n:"Banco Santander",m:"España",p:null,c:null,indicators:null,cur:"€"},
 {s:"IBE",isin:"ES0144580Y14",n:"Iberdrola",m:"España",p:null,c:null,indicators:null,cur:"€"},
 {s:"ITX",isin:"ES0148396007",n:"Inditex",m:"España",p:null,c:null,indicators:null,cur:"€"},
 {s:"AAPL",isin:"US0378331005",n:"Apple",m:"Estados Unidos",p:null,c:null,indicators:null,cur:"$"},
 {s:"NVDA",isin:"US67066G1040",n:"NVIDIA",m:"Estados Unidos",p:null,c:null,indicators:null,cur:"$"},
 {s:"MSFT",isin:"US5949181045",n:"Microsoft",m:"Estados Unidos",p:null,c:null,indicators:null,cur:"$"},
 {s:"ASML",isin:"NL0010273215",n:"ASML",m:"Europa",p:null,c:null,indicators:null,cur:"€"},
 {s:"SAP",isin:"DE0007164600",n:"SAP",m:"Europa",p:null,c:null,indicators:null,cur:"€"},
 {s:"AIR",isin:"NL0000235190",n:"Airbus",m:"Europa",p:null,c:null,indicators:null,cur:"€"},
 {s:"IWDA",isin:"IE00B4L5Y983",n:"iShares Core MSCI World",m:"Europa",p:null,c:null,indicators:null,cur:"€"},
 {s:"BTC",n:"Bitcoin",m:"Cripto",p:null,c:null,indicators:null,cur:"$",cg:"bitcoin"},
 {s:"ETH",n:"Ethereum",m:"Cripto",p:null,c:null,indicators:null,cur:"$",cg:"ethereum"},
 {s:"SOL",n:"Solana",m:"Cripto",p:null,c:null,indicators:null,cur:"$",cg:"solana"}
];

const SUPABASE_URL="https://fhdhylystuhpzifxorer.supabase.co";
const SUPABASE_PUBLISHABLE_KEY="sb_publishable_Dab2BZ5toUqH5e1WCxTJJA_ooiMJQ1o";
const KEY="bolsaworld_v2_state";
const newState=()=>({v:3,cash:10000,holdings:{},realized:0,alerts:[],history:[],autoTrading:false,autoLastAction:{}});
let state=JSON.parse(localStorage.getItem(KEY)||"null")||newState();
state.realized=Number(state.realized)||0;state.holdings=state.holdings||{};state.alerts=state.alerts||[];state.history=state.history||[];
state.autoTrading=!!state.autoTrading;state.autoLastAction=state.autoLastAction||{};
let assets=DEMO.map(x=>({...x,source:"Sin datos",updatedAt:null,error:null})),market="Todos",trade=null;
const $=id=>document.getElementById(id);
const money=(n,cur="€")=>n===null||n===undefined||!Number.isFinite(Number(n))?"—":new Intl.NumberFormat("es-ES",{style:"currency",currency:cur==="€"?"EUR":"USD",maximumFractionDigits:2}).format(n);
const fmt=(n,d=2)=>new Intl.NumberFormat("es-ES",{maximumFractionDigits:d}).format(n);
const FX_KEY="bolsaworld_eurusd";
let eurusd=Number(localStorage.getItem(FX_KEY))||null;
const toEur=(n,cur)=>cur==="$"?(eurusd>0?n/eurusd:null):n;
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
 const clamp=(n)=>Math.max(0,Math.min(100,n));
 const trendScore=clamp(50+(price/sma20-1)*1200);
 const rsiScore=rsi<30?0:rsi<50?(rsi-30)*2.5:rsi<=60?50+(rsi-50)*5:rsi<70?100-(rsi-60)*5:clamp(50-(rsi-70)*5);
 const macdScore=clamp(50+((macdValue-signalValue)/price)*10000);
 const momentum5=(price/values.at(-6)-1)*100;
 const momentumScore=clamp(50+momentum5*10);
 const score=Math.round(trendScore*.30+rsiScore*.25+macdScore*.25+momentumScore*.20);
 return {rsi,macd:macdValue,macdSignal:signalValue,sma20,signal,reason,samples:values.length,score,scoreBreakdown:{trend:Math.round(trendScore),rsi:Math.round(rsiScore),macd:Math.round(macdScore),momentum:Math.round(momentumScore)}};
}

function render(){
 $("cash").textContent=money(state.cash);$("cashHero").textContent=money(state.cash);
 let value=0,pl=0;
 Object.entries(state.holdings).forEach(([s,h])=>{const a=find(s);if(a&&Number.isFinite(a.p)&&h.units>0){const v=toEur(h.units*a.p,a.cur);if(v!==null){value+=v;pl+=state.v===3&&Number.isFinite(h.costEur)?v-h.costEur:toEur((a.p-h.avg)*h.units,a.cur)}}});
 $("portfolio").textContent=money(value);$("unrealized").textContent=money(pl);
 $("return").textContent=fmt(((state.cash+value-10000)/10000)*100,2)+" %";
 $("marketRows").innerHTML=assets.filter(a=>market==="Todos"||a.m===market).map(a=>`<tr><td class="asset">${a.s}<small>${a.n}</small></td><td>${a.m}</td><td>${money(a.p,a.cur)}</td><td class="${Number.isFinite(a.c)?(a.c>=0?"positive":"negative"):""}">${Number.isFinite(a.c)?(a.c>=0?"+":"")+fmt(a.c)+"%":"—"}</td><td>${a.indicators?`<b class="score-number">${a.indicators.score}/100</b>`:"—"}</td><td><span class="tiny">${a.source}</span>${a.updatedAt?`<small class="tiny muted">${a.updatedAt}</small>`:a.error?`<small class="tiny muted">${a.error}</small>`:""}</td><td><button class="tradebtn" data-buy="${a.s}" ${!Number.isFinite(a.p)?"disabled":""}>Comprar</button><button class="tradebtn sell" data-sell="${a.s}" ${!Number.isFinite(a.p)?"disabled":""}>Vender</button></td></tr>`).join("");
 $("portfolioRows").innerHTML=Object.entries(state.holdings).filter(([s,h])=>h.units>0).map(([s,h])=>{const a=find(s);return a?`<tr><td class="asset">${s}<small>${a.n}</small></td><td>${fmt(h.units,6)}</td><td>${money(h.avg,a.cur)}</td><td>${money(h.units*a.p,a.cur)}</td><td class="${a.p>=h.avg?"positive":"negative"}">${money((a.p-h.avg)*h.units,a.cur)}</td></tr>`:""}).join("")||`<tr><td colspan="5" class="muted">Todavía no tienes activos en cartera.</td></tr>`;
 renderAudit();renderBot();
 $("autoTradeToggle").checked=state.autoTrading;
 $("signalCards").innerHTML=assets.map(a=>{
  const ind=a.indicators,valid=ind&&Number.isFinite(a.p);
  const score=valid?ind.score:null;
  const type=!valid?"neutral":score>=80?"buy":score<=19?"sell":"neutral";
  const label=!valid?"Esperando historial":score>=80?"COMPRA · 80–100":score<=19?"VENTA · 0–19":score>=65?"VIGILAR · 65–79":score>=35?"MANTENER · 35–64":"PREPARAR VENTA · 20–34";
  return `<article class="signal"><h3>${a.s} · ${a.n}</h3>${a.isin?`<p class="isin">ISIN ${a.isin}</p>`:""}<span class="badge ${type}">${label}</span>${valid?`<div class="score-row"><b>${score}/100 puntos</b><span>${score>=80?"Compra":score<=19?"Venta":"Neutral"}</span></div><div class="score-track"><i class="${type}" style="width:${score}%"></i></div><p class="tiny muted">Tendencia ${ind.scoreBreakdown.trend} · RSI ${ind.scoreBreakdown.rsi} · MACD ${ind.scoreBreakdown.macd} · Momentum ${ind.scoreBreakdown.momentum}</p>`:""}<p class="muted tiny">${valid?ind.reason:"No hay suficientes velas diarias verificadas para calcular RSI, MACD y SMA20."}</p><div class="signal-metrics"><span>RSI(14): <b>${valid?fmt(ind.rsi,1):"—"}</b></span><span>MACD: <b>${valid?fmt(ind.macd,3):"—"}</b></span><span>SMA(20): <b>${valid?money(ind.sma20,a.cur):"—"}</b></span></div><p class="muted tiny">${valid?`${ind.samples} cierres diarios · ${money(a.p,a.cur)}`:"La señal aparecerá cuando haya historial suficiente."}</p><button class="tradebtn" data-buy="${a.s}" ${!valid||!Number.isFinite(a.p)?"disabled":""}>Practicar compra</button><button class="tradebtn sell" data-sell="${a.s}" ${!valid||!Number.isFinite(a.p)?"disabled":""}>Practicar venta</button></article>`;
 }).join("");
 $("alertSymbol").innerHTML=assets.map(a=>`<option value="${a.s}">${a.s} · ${a.n}</option>`).join("");
 $("alertList").innerHTML=state.alerts.map(x=>`<div class="list-item"><div><b>${x.s}</b><small>${x.dir==="above"?"Por encima de":"Por debajo de"} ${fmt(x.price)} · ${x.hit?"Activada":"Pendiente"}</small></div><button data-delalert="${x.id}">Eliminar</button></div>`).join("")||`<div class="empty">Todavía no has creado alertas.</div>`;
 $("historyList").innerHTML=state.history.slice(0,30).map(x=>`<div class="list-item"><div><b>${x.title}</b><small>${x.detail}</small></div><small>${x.date}</small></div>`).join("")||`<div class="empty">Todavía no hay actividad.</div>`;
 const live=assets.filter(a=>LIVE_SOURCES.includes(a.source)&&Number.isFinite(a.p)).length;
 $("connection").textContent=live?`● Datos externos: ${live}/${assets.length} activos`:"● Esperando datos externos";
}

const LIVE_SOURCES=["Yahoo Finance","Supabase · Twelve Data","CoinGecko"];
const MARKET_CACHE_KEY="bolsaworld_market_cache_v1";
const MARKET_SYMBOLS=["AAPL","NVDA","MSFT","IWDA","SAN","IBE","ITX","ASML","SAP","AIR"];

function applyMarketResults(results,source="Supabase · Twelve Data"){
 for(const [symbol,result] of Object.entries(results||{})){
  const asset=find(symbol);if(!asset)continue;
  if(!result?.ok||!Array.isArray(result.values)){asset.error=result?.error||"Datos no disponibles";continue}
  const rows=result.values,closes=rows.map(x=>Number(x.close)).filter(v=>Number.isFinite(v)&&v>0);
  if(closes.length<35){asset.error="Historial diario insuficiente";continue}
  const live=Number(result.price),hasLive=Number.isFinite(live)&&live>0,price=hasLive?live:closes.at(-1),previous=hasLive&&Number(result.previousClose)>0?Number(result.previousClose):closes.at(-2),ind=calculateIndicators(closes);
  if(!ind){asset.error="No se pudieron calcular los indicadores";continue}
  asset.p=price;asset.c=previous>0?((price-previous)/previous)*100:null;asset.indicators=ind;
  asset.source=source;if(result.currency==="EUR")asset.cur="€";else if(result.currency==="USD")asset.cur="$";asset.updatedAt=rows.at(-1).datetime||new Date().toLocaleString("es-ES");asset.error=null;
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

async function requestYahooBatch(symbols){
 const response=await fetch(`${SUPABASE_URL}/functions/v1/market-data-yahoo`,{
  method:"POST",
  headers:{"Content-Type":"application/json","apikey":SUPABASE_PUBLISHABLE_KEY},
  body:JSON.stringify({symbols})
 });
 const data=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(data.error||`Yahoo proxy HTTP ${response.status}`);
 if(!data.results)throw new Error("Respuesta vacía del proxy");
 return data.results;
}

const lastSignals={};
const AUTO_INVEST_EUR=20;
function runAutoTrading(){
 if(!state.autoTrading||state.v!==3)return;
 let changed=false;
 for(const a of assets){
  const ind=a.indicators;
  if(!ind||ind.samples<35||!Number.isFinite(a.p)||!LIVE_SOURCES.includes(a.source))continue;
  const holding=state.holdings[a.s]||{units:0,avg:a.p,costEur:0};
  const last=state.autoLastAction[a.s]||{};
  // No repetir una operación del mismo tipo en cada actualización.
  if(ind.score>=80&&ind.signal==="buy"&&holding.units<=0&&last.side!=="buy"){
   const fx=a.cur==="$"?eurusd:1;
   if(!(fx>0)||state.cash<AUTO_INVEST_EUR)continue;
   const units=AUTO_INVEST_EUR*fx/a.p;
   state.holdings[a.s]={units,avg:a.p,costEur:AUTO_INVEST_EUR};
   state.cash-=AUTO_INVEST_EUR;
   state.autoLastAction[a.s]={side:"buy",at:Date.now(),score:ind.score};
   log("Compra automática simulada",`${a.s} · ${AUTO_INVEST_EUR} € · ${ind.score}/100`);
   changed=true;
  }else if(ind.score<=19&&ind.signal==="sell"&&holding.units>0&&last.side!=="sell"){
   const proceeds=toEur(holding.units*a.p,a.cur);
   if(proceeds===null)continue;
   const units=holding.units,cost=Number(holding.costEur)||0;
   state.realized+=proceeds-cost;
   state.cash+=proceeds;
   state.holdings[a.s]={...holding,units:0,costEur:0};
   state.autoLastAction[a.s]={side:"sell",at:Date.now(),score:ind.score};
   log("Venta automática simulada",`${a.s} · ${fmt(units,6)} unidades · ${ind.score}/100 · resultado ${money(proceeds-cost)}`);
   changed=true;
  }
 }
 if(changed){save();render();toast("Operación automática virtual registrada")}
}

function notifyBuySignals(){
 assets.forEach(a=>{
  const sig=a.indicators&&Number.isFinite(a.p)?a.indicators.signal:null;
  if(!sig)return;
  const prev=lastSignals[a.s];lastSignals[a.s]=sig;
  if(prev&&prev!==sig&&(sig==="buy"||sig==="sell")){
   const label=sig==="buy"?"posible compra":"posible venta";
   toast(`Señal: ${label} en ${a.s}`);log("Nueva señal",`${a.s} · ${label}`);
  }
 });
}

function finishMarketRefresh(){
 const actual=assets.filter(a=>Number.isFinite(a.p)&&LIVE_SOURCES.includes(a.source)).length;
 $("updated").textContent=`Consulta ${new Date().toLocaleString("es-ES")}: ${actual} activos con cotización externa recibida. Los demás muestran «—» porque no hay datos verificados.`;
 try{checkAlerts();notifyBuySignals();runAutoTrading()}catch(e){console.error(e)}finally{render()}
}

const MARKET_BATCH_SIZE=4;
const MARKET_REFRESH_INTERVAL=65000;
let marketBatchIndex=0;
let marketRefreshTimer=null;
let marketRefreshInFlight=false;
let marketCurrentBatch=[];

async function refreshCoinPrices(){
 const coins=assets.filter(a=>a.cg);
 if(!coins.length)return;
 try{
  const ids=coins.map(a=>a.cg).join(",");
  const response=await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=usd&include_24hr_change=true`);
  if(!response.ok)throw new Error(`CoinGecko HTTP ${response.status}`);
  const data=await response.json();
  coins.forEach(a=>{const q=data[a.cg],price=Number(q?.usd);if(Number.isFinite(price)&&price>0){a.p=price;a.c=Number.isFinite(Number(q.usd_24h_change))?Number(q.usd_24h_change):null;a.source="CoinGecko";a.updatedAt=new Date().toLocaleString("es-ES");a.error=null}else{a.error="Cotización no disponible"}});
 }catch(error){coins.forEach(a=>a.error=error.message||"CoinGecko no disponible")}
}

async function refresh(){
 if(marketRefreshInFlight)return;
 marketRefreshInFlight=true;
 if(marketRefreshTimer){clearTimeout(marketRefreshTimer);marketRefreshTimer=null;}
 try{
  await refreshCoinPrices();
  let results,source,batch;
  try{
   batch=MARKET_SYMBOLS;marketCurrentBatch=batch;
   $("updated").textContent="Actualizando cotizaciones…";render();
   results=await requestYahooBatch([...batch,"EURUSD"]);source="Yahoo Finance";
  }catch(yahooError){
   console.warn("Yahoo no disponible, usando Twelve Data:",yahooError.message);
   const start=marketBatchIndex;
   batch=MARKET_SYMBOLS.slice(start,start+MARKET_BATCH_SIZE);
   marketCurrentBatch=batch;
   marketBatchIndex=(start+MARKET_BATCH_SIZE)%MARKET_SYMBOLS.length;
   $("updated").textContent=`Actualizando ${batch.join(", ")}… El resto se actualizará por turnos cada minuto.`;
   render();
   results=await requestMarketBatch(batch);source="Supabase · Twelve Data";
  }
  applyMarketResults(results,source);loadBotPositions();
  const fxRes=results.EURUSD;
  if(source==="Yahoo Finance"&&fxRes?.ok&&Array.isArray(fxRes.values)&&fxRes.values.length){const r=Number(fxRes.values.at(-1).close);if(r>0.5&&r<2){eurusd=r;try{localStorage.setItem(FX_KEY,String(r))}catch{}}}
  let cache={};try{cache=JSON.parse(localStorage.getItem(MARKET_CACHE_KEY)||"{}")}catch{}
  cache.results={...(cache.results||{}),...results};
  cache.updatedAt=Date.now();
  cache.lastBatch=batch;
  try{localStorage.setItem(MARKET_CACHE_KEY,JSON.stringify(cache))}catch{}
  finishMarketRefresh();
  $("updated").textContent+=(eurusd?` Cambio: 1 € = ${fmt(eurusd,4)} US$.`:"")+` Próxima actualización automática en ${Math.round(MARKET_REFRESH_INTERVAL/1000)} segundos.`;
 }catch(error){
  marketCurrentBatch.forEach(symbol=>{const a=find(symbol);if(a&&!a.updatedAt)a.error=error.message||"Error de conexión"});
  finishMarketRefresh();
  $("updated").textContent=`No se pudo actualizar este grupo: ${error.message||"error de conexión"}. Se reintentará automáticamente.`;
 }finally{
  marketRefreshInFlight=false;
  marketRefreshTimer=setTimeout(refresh,MARKET_REFRESH_INTERVAL);
 }
}
function checkAlerts(){
 state.alerts.forEach(x=>{const a=find(x.s);if(a&&Number.isFinite(a.p)&&!x.hit&&((x.dir==="above"&&a.p>=x.price)||(x.dir==="below"&&a.p<=x.price))){x.hit=true;log("Alerta activada",`${a.s} alcanzó ${money(a.p,a.cur)}`);toast(`Alerta: ${a.s} alcanzó el objetivo`)}});
 save();
}
function openTrade(s,side){
 const a=find(s);if(!a||!Number.isFinite(a.p))return toast("No hay cotización externa disponible");
 trade={s,side};$("tradeTitle").textContent=(side==="buy"?"Comprar ":"Vender ")+a.s;$("tradeQuote").textContent=`${a.n} · ${money(a.p,a.cur)} (precio de referencia)`;$("tradeUnits").value=1;calcTotal();$("tradeModal").classList.remove("hidden");
}
function calcTotal(){if(!trade)return;const a=find(trade.s),u=Number($("tradeUnits").value)||0;const eur=toEur(a.p*u,a.cur);$("tradeTotal").textContent=money(a.p*u,a.cur)+(a.cur==="$"&&eur!==null?` ≈ ${money(eur)}`:"")}
function executeTrade(){
 const a=find(trade.s);if(!a||!Number.isFinite(a.p))return toast("Cotización no disponible");
 const u=Number($("tradeUnits").value),cost=u*a.p;if(!u||u<=0)return toast("Introduce unidades válidas");if(state.v!==3)return toast("Primero revisa el cuadre de tu cartera (pestaña Mi cartera)");
 const costEur=toEur(cost,a.cur);if(costEur===null)return toast("Tipo de cambio EUR/USD no disponible todavía");
 const h=state.holdings[trade.s]||{units:0,avg:a.p,costEur:0};if(!Number.isFinite(h.costEur))h.costEur=0;
 if(trade.side==="buy"){if(state.cash<costEur)return toast("Saldo virtual insuficiente");h.avg=(h.avg*h.units+cost)/(h.units+u);h.units+=u;h.costEur+=costEur;state.cash-=costEur;log("Compra simulada",`${u} ${a.s} · ${money(cost,a.cur)}${a.cur==="$"?" ("+money(costEur)+")":""}`)}
 else{if(h.units<u)return toast("No tienes tantas unidades");const sold=h.units>0?h.costEur*(u/h.units):0;state.realized+=costEur-sold;h.costEur=Math.max(0,h.costEur-sold);h.units-=u;if(h.units<=1e-9){h.units=0;h.costEur=0}state.cash+=costEur;log("Venta simulada",`${u} ${a.s} · ${money(cost,a.cur)}${a.cur==="$"?" ("+money(costEur)+")":""}`)}
 state.holdings[trade.s]=h;save();$("tradeModal").classList.add("hidden");render();toast("Operación simulada realizada");
}

document.querySelectorAll(".tab").forEach(b=>b.onclick=()=>{document.querySelectorAll(".tab,.panel").forEach(x=>x.classList.remove("active"));b.classList.add("active");$(b.dataset.tab).classList.add("active")});
document.querySelectorAll(".filter").forEach(b=>b.onclick=()=>{document.querySelectorAll(".filter").forEach(x=>x.classList.remove("active"));b.classList.add("active");market=b.dataset.market;render()});
$("autoTradeToggle").onchange=e=>{state.autoTrading=e.target.checked;save();log("Automatización virtual",state.autoTrading?"Activada":"Desactivada");render();toast(state.autoTrading?"Automatización virtual activada":"Automatización virtual desactivada")};
document.addEventListener("click",e=>{const b=e.target.closest("[data-buy],[data-sell],[data-delalert]");if(!b)return;if(b.dataset.buy)openTrade(b.dataset.buy,"buy");if(b.dataset.sell)openTrade(b.dataset.sell,"sell");if(b.dataset.delalert){state.alerts=state.alerts.filter(x=>x.id!==b.dataset.delalert);save();render()}});
$("tradeUnits").oninput=calcTotal;$("confirmTrade").onclick=executeTrade;$("closeTrade").onclick=$("cancelTrade").onclick=()=>$("tradeModal").classList.add("hidden");
$("alertForm").onsubmit=e=>{e.preventDefault();state.alerts.push({id:crypto.randomUUID(),s:$("alertSymbol").value,dir:$("alertDirection").value,price:Number($("alertPrice").value),hit:false});log("Nueva alerta",`${$("alertSymbol").value} · ${fmt(Number($("alertPrice").value))}`);save();render();e.target.reset();toast("Alerta creada")};
$("settingsBtn").onclick=()=>$("settingsModal").classList.remove("hidden");
$("closeSettings").onclick=()=>$("settingsModal").classList.add("hidden");
$("closeSettingsInfo").onclick=()=>$("settingsModal").classList.add("hidden");
$("resetBtn").onclick=()=>{if(confirm("¿Reiniciar el saldo, cartera, alertas e historial de simulación?")){state=newState();save();render();$("settingsModal").classList.add("hidden");toast("Simulación reiniciada")}};
$("resetBtn2").onclick=$("resetBtn").onclick;

// ---------- Cuadre de la cartera ----------
function hasUsdHoldings(){return Object.entries(state.holdings).some(([s,h])=>h.units>0&&find(s)?.cur==="$")}
function upgradeIfClean(){ // estado antiguo sin dólares: no hay nada que corregir
 if(state.v===3)return;
 const hold=Object.entries(state.holdings).filter(([s,h])=>h.units>0);
 if(!hold.length||(!hasUsdHoldings()&&hold.every(([s])=>find(s)))){hold.forEach(([s,h])=>{h.costEur=h.units*h.avg});state.realized=state.cash+hold.reduce((t,[s,h])=>t+h.costEur,0)-10000;state.v=3;save()}
}
function auditPortfolio(){
 const cost=Object.values(state.holdings).reduce((t,h)=>t+(Number.isFinite(h.costEur)?h.costEur:0),0);
 return {diff:state.cash+cost-10000-state.realized,cost};
}
function legacyRefund(){ // dólares descontados sin convertir: efectivo de más gastado
 if(!(eurusd>0))return null;
 return Object.entries(state.holdings).reduce((t,[s,h])=>{const a=find(s);return a&&a.cur==="$"&&h.units>0?t+h.units*h.avg*(1-1/eurusd):t},0);
}
function renderAudit(){
 const box=$("audit");if(!box)return;upgradeIfClean();
 if(state.v!==3){
  const r=legacyRefund();
  box.innerHTML=`<div class="notice"><b>Cartera de una versión anterior.</b> Las compras en dólares pueden haberse descontado sin convertir a euros, y por eso el efectivo no cuadra con el resultado.${r===null?" Espera a recibir el tipo de cambio EUR/USD para estimar el ajuste.":` Ajuste estimado: <b>+${money(r)}</b> de efectivo.`}<div class="settings-actions"><button class="primary" id="auditFix" ${r===null?"disabled":""}>Corregir cuadre</button><button class="outline" id="auditKeep">Dejar como está</button></div><small class="tiny muted">Hasta que elijas, las operaciones nuevas están bloqueadas. La estimación supone que no vendiste dólares antes de esta versión; si dudas, usa «Reiniciar simulación».</small></div>`;
  return;
 }
 const {diff}=auditPortfolio();
 box.innerHTML=Math.abs(diff)<0.05?`<p class="tiny muted">✓ Cuadre correcto: efectivo + coste de la cartera − beneficio realizado (${money(state.realized)}) = 10.000 €.</p>`:`<div class="notice"><b>Descuadre de ${money(diff)}.</b> Efectivo + coste de la cartera no coincide con 10.000 € + beneficio realizado. Pulsa «Reiniciar simulación» si quieres empezar limpio.</div>`;
}
function fixLegacy(keep){
 const r=keep?0:legacyRefund();if(r===null)return toast("Aún no hay tipo de cambio EUR/USD");
 if(!keep&&!confirm(`Se sumarán ${money(r)} al efectivo para corregir las compras en dólares. ¿Continuar?`))return;
 Object.entries(state.holdings).forEach(([s,h])=>{const a=find(s);if(h.units>0&&a){const c=toEur(h.units*h.avg,a.cur);h.costEur=Number.isFinite(c)?c:h.units*h.avg}});
 if(!keep)state.cash+=r;state.realized=state.cash+Object.values(state.holdings).reduce((t,h)=>t+(Number.isFinite(h.costEur)?h.costEur:0),0)-10000;state.v=3;
 log(keep?"Cuadre revisado":"Cuadre corregido",keep?"Se mantuvo el estado anterior":`Efectivo +${money(r)} por compras en dólares`);save();render();toast(keep?"Cartera revisada":"Cuadre corregido");
}
document.addEventListener("click",e=>{if(e.target.id==="auditFix")fixLegacy(false);if(e.target.id==="auditKeep")fixLegacy(true)});

// ---------- Posiciones del bot de Telegram ----------
let botPositions=null,botError=null;
const esc=t=>String(t??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function loadBotPositions(){
 try{
  const r=await fetch(`${SUPABASE_URL}/functions/v1/bot-positions`,{headers:{"apikey":SUPABASE_PUBLISHABLE_KEY}});
  const d=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error(d.error||`HTTP ${r.status}`);
  botPositions=Array.isArray(d.positions)?d.positions:[];botError=null;
 }catch(e){botError=e.message||"No disponible"}
 renderBot();
}
function renderBot(){
 const body=$("botRows");if(!body)return;
 if(botError&&!botPositions){body.innerHTML=`<tr><td colspan="7" class="muted">No se pudo leer el bot (${esc(botError)}).</td></tr>`;return}
 if(!botPositions||!botPositions.length){body.innerHTML=`<tr><td colspan="7" class="muted">${botPositions?"El bot todavía no tiene posiciones. Usa /compre SAN en Telegram.":"Cargando…"}</td></tr>`;return}
 const FEE=1;
 body.innerHTML=botPositions.map(p=>{
  const a=find(p.symbol),open=p.status==="open",price=open?(a&&Number.isFinite(a.p)?a.p:null):Number(p.close_price),buy=Number(p.buy_price),inv=Number(p.invest_eur);
  const g=price?((price/buy)-1)*100:null,net=price?(inv*price/buy-FEE)-(inv+FEE):null;
  const cur=p.currency==="USD"?"$":"€",date=new Date(open?p.opened_at:p.closed_at).toLocaleDateString("es-ES");
  return `<tr><td class="asset">${esc(p.symbol)}<small>${p.source==="sim"?"simulada":"real (manual)"}</small></td><td>${fmt(Number(p.units),4)}</td><td>${money(buy,cur)}</td><td>${price?money(price,cur):"—"}</td><td class="${g===null?"":g>=0?"positive":"negative"}">${g===null?"—":(g>=0?"+":"")+fmt(g)+" %"}<small class="tiny muted">${net===null?"":"neto "+money(net)}</small></td><td><span class="pill ${open?"":"warning"}">${open?"Abierta":"Cerrada"}</span></td><td>${date}</td></tr>`;
 }).join("");
}

render();refresh();
