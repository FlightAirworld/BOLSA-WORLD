const DEMO=[
 {s:"SAN",n:"Banco Santander",m:"España",p:null,c:null,indicators:null,cur:"€",td:"SAN"},
 {s:"IBE",n:"Iberdrola",m:"España",p:null,c:null,indicators:null,cur:"€",td:"IBE"},
 {s:"ITX",n:"Inditex",m:"España",p:null,c:null,indicators:null,cur:"€",td:"ITX"},
 {s:"AAPL",n:"Apple",m:"Estados Unidos",p:null,c:null,indicators:null,cur:"$",td:"AAPL"},
 {s:"NVDA",n:"NVIDIA",m:"Estados Unidos",p:null,c:null,indicators:null,cur:"$",td:"NVDA"},
 {s:"MSFT",n:"Microsoft",m:"Estados Unidos",p:null,c:null,indicators:null,cur:"$",td:"MSFT"},
 {s:"ASML",n:"ASML",m:"Europa",p:null,c:null,indicators:null,cur:"€",td:"ASML"},
 {s:"SAP",n:"SAP",m:"Europa",p:null,c:null,indicators:null,cur:"€",td:"SAP"},
 {s:"AIR",n:"Airbus",m:"Europa",p:null,c:null,indicators:null,cur:"€",td:"AIR"},
 {s:"BTC",n:"Bitcoin",m:"Cripto",p:null,c:null,indicators:null,cur:"$",cg:"bitcoin"},
 {s:"ETH",n:"Ethereum",m:"Cripto",p:null,c:null,indicators:null,cur:"$",cg:"ethereum"},
 {s:"SOL",n:"Solana",m:"Cripto",p:null,c:null,indicators:null,cur:"$",cg:"solana"}
];
const KEY="bolsaworld_v2_state", APIKEY="bolsaworld_v2_twelvedata";
let state=JSON.parse(localStorage.getItem(KEY)||"null")||{cash:10000,holdings:{},alerts:[],history:[]};
let assets=DEMO.map(x=>({...x,source:"Sin datos",updatedAt:null,error:null})),market="Todos",trade=null;
const $=id=>document.getElementById(id);
const money=(n,cur="€")=>n===null||n===undefined||!Number.isFinite(Number(n))?"—":new Intl.NumberFormat("es-ES",{style:"currency",currency:cur==="€"?"EUR":"USD",maximumFractionDigits:2}).format(n);
const fmt=(n,d=2)=>new Intl.NumberFormat("es-ES",{maximumFractionDigits:d}).format(n);
function save(){localStorage.setItem(KEY,JSON.stringify(state))}
function toast(s){$("toast").textContent=s;$("toast").classList.add("show");setTimeout(()=>$("toast").classList.remove("show"),2400)}
function find(s){return assets.find(a=>a.s===s)}

function emaSeries(values, period){
  if(values.length<period)return [];
  const k=2/(period+1), out=[];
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
  const gains=changes.map(v=>Math.max(v,0)), losses=changes.map(v=>Math.max(-v,0));
  let avgGain=gains.slice(0,14).reduce((a,b)=>a+b,0)/14;
  let avgLoss=losses.slice(0,14).reduce((a,b)=>a+b,0)/14;
  let rsi=avgLoss===0?100:100-(100/(1+avgGain/avgLoss));
  for(let i=14;i<gains.length;i++){
    avgGain=(avgGain*13+gains[i])/14;
    avgLoss=(avgLoss*13+losses[i])/14;
    rsi=avgLoss===0?100:100-(100/(1+avgGain/avgLoss));
  }
  const ema12=emaSeries(values,12), ema26=emaSeries(values,26);
  if(!ema12.length||!ema26.length)return null;
  // Alinear EMA12 y EMA26 desde el punto en que ambas existen.
  const macd=[];
  const offset12=values.length-ema12.length, offset26=values.length-ema26.length;
  const start=Math.max(offset12,offset26);
  for(let i=start;i<values.length;i++)macd.push(ema12[i-offset12]-ema26[i-offset26]);
  const signalSeries=emaSeries(macd,9);
  if(!signalSeries.length)return null;
  const macdValue=macd[macd.length-1], signalValue=signalSeries[signalSeries.length-1];
  const sma20=values.slice(-20).reduce((a,b)=>a+b,0)/20;
  const price=values[values.length-1];
  let signal="hold", reason="Los indicadores no muestran una coincidencia suficiente.";
  if(price>sma20 && macdValue>signalValue && rsi>=50 && rsi<70){
    signal="buy"; reason="Precio sobre SMA20, MACD por encima de su señal y RSI entre 50 y 70.";
  }else if(price<sma20 && macdValue<signalValue && rsi<50){
    signal="sell"; reason="Precio bajo SMA20, MACD por debajo de su señal y RSI inferior a 50.";
  }else if(rsi>=70){
    signal="hold"; reason="RSI en zona de sobrecompra; evitar una compra automática.";
  }
  return {rsi,macd:macdValue,macdSignal:signalValue,sma20,signal,reason,samples:values.length};
}

function render(){
 $("cash").textContent=money(state.cash);$("cashHero").textContent=money(state.cash);
 let value=0,pl=0;Object.entries(state.holdings).forEach(([s,h])=>{let a=find(s);if(a&&Number.isFinite(a.p)){value+=h.units*a.p;pl+=(a.p-h.avg)*h.units}});
 $("portfolio").textContent=money(value);$("unrealized").textContent=money(pl);const totalEquity=state.cash+value;const returnPct=((totalEquity-10000)/10000)*100;$("return").textContent=fmt(returnPct,2)+" %";
 $("marketRows").innerHTML=assets.filter(a=>market==="Todos"||a.m===market).map(a=>`<tr><td class="asset">${a.s}<small>${a.n}</small></td><td>${a.m}</td><td>${money(a.p,a.cur)}</td><td class="${Number.isFinite(a.c)?(a.c>=0?"positive":"negative"):""}">${Number.isFinite(a.c)?(a.c>=0?"+":"")+fmt(a.c)+"%":"—"}</td><td><span class="tiny">${a.source}</span>${a.updatedAt?`<small class="tiny muted">${a.updatedAt}</small>`:a.error?`<small class="tiny muted">${a.error}</small>`:""}</td><td><button class="tradebtn" data-buy="${a.s}" ${!Number.isFinite(a.p)?"disabled":""}>Comprar</button><button class="tradebtn sell" data-sell="${a.s}" ${!Number.isFinite(a.p)?"disabled":""}>Vender</button></td></tr>`).join("");
 $("portfolioRows").innerHTML=Object.entries(state.holdings).filter(([s,h])=>h.units>0).map(([s,h])=>{let a=find(s);return a?`<tr><td class="asset">${s}<small>${a.n}</small></td><td>${fmt(h.units,6)}</td><td>${money(h.avg,a.cur)}</td><td>${money(h.units*a.p,a.cur)}</td><td class="${a.p>=h.avg?"positive":"negative"}">${money((a.p-h.avg)*h.units,a.cur)}</td></tr>`:""}).join("")||`<tr><td colspan="5" class="muted">Todavía no tienes activos en cartera.</td></tr>`;
 $("signalCards").innerHTML=assets.map(a=>{
   const ind=a.indicators;
   const valid=ind&&Number.isFinite(a.p);
   const type=!valid?"neutral":ind.signal==="buy"?"buy":ind.signal==="sell"?"sell":"neutral";
   const label=!valid?"Esperando historial suficiente":type==="buy"?"POSIBLE COMPRA":type==="sell"?"POSIBLE VENTA":"MANTENER";
   return `<article class="signal"><h3>${a.s} · ${a.n}</h3><span class="badge ${type}">${label}</span>
   <p class="muted tiny">${valid?ind.reason:"No hay suficientes velas diarias verificadas para calcular RSI, MACD y SMA20."}</p>
   <div class="signal-metrics">
    <span>RSI(14): <b>${valid?fmt(ind.rsi,1):"—"}</b></span>
    <span>MACD: <b>${valid?fmt(ind.macd,3):"—"}</b></span>
    <span>SMA(20): <b>${valid?money(ind.sma20,a.cur):"—"}</b></span>
   </div>
   <p class="muted tiny">${valid?`${ind.samples} cierres diarios · ${money(a.p,a.cur)}`:"La señal no se inventa: aparecerá cuando la API entregue historial suficiente."}</p>
   <button class="tradebtn" data-buy="${a.s}" ${!valid||type!=="buy"?"disabled":""}>Practicar compra</button>
   <button class="tradebtn sell" data-sell="${a.s}" ${!valid||type!=="sell"?"disabled":""}>Practicar venta</button></article>`;
 }).join("");
 $("alertSymbol").innerHTML=assets.map(a=>`<option value="${a.s}">${a.s} · ${a.n}</option>`).join("");
 $("alertList").innerHTML=state.alerts.map(x=>`<div class="list-item"><div><b>${x.s}</b><small>${x.dir==="above"?"Por encima de":"Por debajo de"} ${fmt(x.price)} · ${x.hit?"Activada":"Pendiente"}</small></div><button data-delalert="${x.id}">Eliminar</button></div>`).join("")||`<div class="empty">Todavía no has creado alertas.</div>`;
 $("historyList").innerHTML=state.history.slice(0,30).map(x=>`<div class="list-item"><div><b>${x.title}</b><small>${x.detail}</small></div><small>${x.date}</small></div>`).join("")||`<div class="empty">Todavía no hay actividad.</div>`;
 let live=assets.filter(a=>a.source==="Twelve Data"||a.source==="CoinGecko").length;$("connection").textContent=live===assets.length?"● Todos los activos con datos externos":live?`● Datos externos: ${live}/${assets.length} activos`:"● Sin cotizaciones externas verificadas";
}
function log(title,detail){state.history.unshift({title,detail,date:new Date().toLocaleString("es-ES")});save()}
function openTrade(s,side){let a=find(s);if(!a||!Number.isFinite(a.p))return toast("No hay cotización externa disponible para este activo");trade={s,side};$("tradeTitle").textContent=(side==="buy"?"Comprar ":"Vender ")+a.s;$("tradeQuote").textContent=`${a.n} · ${money(a.p,a.cur)} (precio de referencia)`;$("tradeUnits").value=1;calcTotal();$("tradeModal").classList.remove("hidden")}
function calcTotal(){if(!trade)return;let a=find(trade.s),u=Number($("tradeUnits").value)||0;$("tradeTotal").textContent=money(a.p*u,a.cur)}
function executeTrade(){let a=find(trade.s);if(!a||!Number.isFinite(a.p))return toast("Cotización no disponible; operación cancelada");let u=Number($("tradeUnits").value),cost=u*a.p;if(!u||u<=0)return toast("Introduce unidades válidas");let h=state.holdings[trade.s]||{units:0,avg:a.p};if(trade.side==="buy"){if(state.cash<cost)return toast("Saldo virtual insuficiente");h.avg=(h.avg*h.units+cost)/(h.units+u);h.units+=u;state.cash-=cost;log("Compra simulada",`${u} ${a.s} · ${money(cost,a.cur)}`)}else{if(h.units<u)return toast("No tienes tantas unidades");h.units-=u;state.cash+=cost;log("Venta simulada",`${u} ${a.s} · ${money(cost,a.cur)}`)}state.holdings[trade.s]=h;save();$("tradeModal").classList.add("hidden");render();toast("Operación simulada realizada")}
async function refresh(){
  // Cada consulta comienza sin reutilizar cotizaciones de una actualización anterior.
  // Así, si un proveedor falla, un precio antiguo no puede seguir pareciendo actual.
  assets.forEach(a=>{
    a.p=null;
    a.c=null;
    a.source="Sin datos";
    a.updatedAt=null;
    a.error=null;
    a.indicators=null;
  });

  const key=localStorage.getItem(APIKEY);
  let successes=0;

  const stockAssets=assets.filter(a=>a.td);
  // El plan gratuito de Twelve Data puede limitar las llamadas por minuto.
  // Se consultan como máximo 8 símbolos por actualización y se rota el que queda pendiente.
  const batchKey="bolsaworld_v2_stock_cursor";
  let cursor=Number(localStorage.getItem(batchKey)||0)%Math.max(stockAssets.length,1);
  const batch=stockAssets.length>8
    ? Array.from({length:8},(_,i)=>stockAssets[(cursor+i)%stockAssets.length])
    : stockAssets;
  if(stockAssets.length>8)localStorage.setItem(batchKey,String((cursor+8)%stockAssets.length));
  if(!key){
    stockAssets.forEach(a=>a.error="Falta clave Twelve Data");
  }else{
    const selected=new Set(batch.map(a=>a.s));
    stockAssets.filter(a=>!selected.has(a.s)).forEach(a=>{
      a.error="Pendiente de consulta por límite de peticiones; pulsa Actualizar más tarde";
    });
    for(const a of batch){
      try{
        const url=`https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(a.td)}&interval=1day&outputsize=100&apikey=${encodeURIComponent(key)}`;
        const r=await fetch(url);
        if(!r.ok)throw new Error(`HTTP ${r.status}`);
        const j=await r.json();
        if(j.status==="error"||j.code)throw new Error(j.message||"Error de Twelve Data");
        if(!Array.isArray(j.values)||j.values.length<35)throw new Error("Historial diario insuficiente para calcular indicadores");
        const rows=j.values.slice().sort((x,y)=>String(x.datetime).localeCompare(String(y.datetime)));
        const closes=rows.map(x=>Number(x.close)).filter(v=>Number.isFinite(v)&&v>0);
        if(closes.length<35)throw new Error("Menos de 35 cierres diarios válidos");
        const latest=closes[closes.length-1], previous=closes[closes.length-2];
        a.p=latest;
        a.c=previous>0?((latest-previous)/previous)*100:null;
        a.indicators=calculateIndicators(closes);
        if(!a.indicators)throw new Error("No se pudieron calcular RSI, MACD y SMA20");
        a.source="Twelve Data · histórico diario";
        a.updatedAt=rows[rows.length-1].datetime||new Date().toLocaleString("es-ES");
        a.error=null;
        successes++;
      }catch(e){
        a.p=null;a.c=null;a.indicators=null;
        a.source="Sin datos";a.updatedAt=null;
        a.error=e.message||"Historial no disponible";
      }
    }
  }

  const coins=assets.filter(a=>a.cg);
  try{
    const ids=coins.map(a=>a.cg).join(",");
    const r=await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=usd&include_24hr_change=true`);
    if(!r.ok)throw new Error(`HTTP ${r.status}`);
    const j=await r.json();

    coins.forEach(a=>{
      const q=j[a.cg];
      const price=q&&q.usd!==null&&q.usd!==undefined?Number(q.usd):NaN;
      const rawChange=q?q.usd_24h_change:null;
      const change=(rawChange!==null&&rawChange!==undefined)?Number(rawChange):null;
      if(Number.isFinite(price)&&price>0){
        a.p=price;
        a.c=Number.isFinite(change)?change:null;
        a.source="CoinGecko";
        a.updatedAt=new Date().toLocaleString("es-ES");
        a.error=null;
        successes++;
      }else{
        a.p=null;
        a.c=null;
        a.source="Sin datos";
        a.updatedAt=null;
        a.error="Cripto no disponible en CoinGecko";
      }
    });
  }catch(e){
    coins.forEach(a=>{
      a.p=null;
      a.c=null;
      a.source="Sin datos";
      a.updatedAt=null;
      a.error=e.message||"CoinGecko no disponible";
    });
  }

  const total=assets.length;
  const live=assets.filter(a=>(a.source==="Twelve Data"||a.source==="CoinGecko")&&Number.isFinite(a.p)).length;
  $("updated").textContent=`Consulta ${new Date().toLocaleString("es-ES")}: ${live} de ${total} activos con cotización recibida en esta actualización. Los que muestran «—» no tienen datos disponibles; no se reutilizan precios anteriores ni se sustituyen por precios ficticios.`;
  checkAlerts();
  render();
  toast(live===total?"Cotizaciones externas recibidas":`${live}/${total} activos con datos externos`);
}
function checkAlerts(){state.alerts.forEach(x=>{let a=find(x.s);if(a&&Number.isFinite(a.p)&&!x.hit&&((x.dir==="above"&&a.p>=x.price)||(x.dir==="below"&&a.p<=x.price))){x.hit=true;log("Alerta activada",`${a.s} alcanzó ${money(a.p,a.cur)}`);toast(`Alerta: ${a.s} alcanzó el objetivo`)}});save()}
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
