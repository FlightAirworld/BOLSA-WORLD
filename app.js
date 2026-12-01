const DEMO=[
 {s:"SAN",n:"Banco Santander",m:"España",p:null,c:null,cur:"€",td:"SAN"},
 {s:"IBE",n:"Iberdrola",m:"España",p:null,c:null,cur:"€",td:"IBE"},
 {s:"ITX",n:"Inditex",m:"España",p:null,c:null,cur:"€",td:"ITX"},
 {s:"AAPL",n:"Apple",m:"Estados Unidos",p:null,c:null,cur:"$",td:"AAPL"},
 {s:"NVDA",n:"NVIDIA",m:"Estados Unidos",p:null,c:null,cur:"$",td:"NVDA"},
 {s:"MSFT",n:"Microsoft",m:"Estados Unidos",p:null,c:null,cur:"$",td:"MSFT"},
 {s:"ASML",n:"ASML",m:"Europa",p:null,c:null,cur:"€",td:"ASML"},
 {s:"SAP",n:"SAP",m:"Europa",p:null,c:null,cur:"€",td:"SAP"},
 {s:"AIR",n:"Airbus",m:"Europa",p:null,c:null,cur:"€",td:"AIR"},
 {s:"BTC",n:"Bitcoin",m:"Cripto",p:null,c:null,cur:"$",cg:"bitcoin"},
 {s:"ETH",n:"Ethereum",m:"Cripto",p:null,c:null,cur:"$",cg:"ethereum"},
 {s:"SOL",n:"Solana",m:"Cripto",p:null,c:null,cur:"$",cg:"solana"}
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
function render(){
 $("cash").textContent=money(state.cash);$("cashHero").textContent=money(state.cash);
 let value=0,pl=0;Object.entries(state.holdings).forEach(([s,h])=>{let a=find(s);if(a&&Number.isFinite(a.p)){value+=h.units*a.p;pl+=(a.p-h.avg)*h.units}});
 $("portfolio").textContent=money(value);$("unrealized").textContent=money(pl);const totalEquity=state.cash+value;const returnPct=((totalEquity-10000)/10000)*100;$("return").textContent=fmt(returnPct,2)+" %";
 $("marketRows").innerHTML=assets.filter(a=>market==="Todos"||a.m===market).map(a=>`<tr><td class="asset">${a.s}<small>${a.n}</small></td><td>${a.m}</td><td>${money(a.p,a.cur)}</td><td class="${Number.isFinite(a.c)?(a.c>=0?"positive":"negative"):""}">${Number.isFinite(a.c)?(a.c>=0?"+":"")+fmt(a.c)+"%":"—"}</td><td><span class="tiny">${a.source}</span>${a.updatedAt?`<small class="tiny muted">${a.updatedAt}</small>`:a.error?`<small class="tiny muted">${a.error}</small>`:""}</td><td><button class="tradebtn" data-buy="${a.s}" ${!Number.isFinite(a.p)?"disabled":""}>Comprar</button><button class="tradebtn sell" data-sell="${a.s}" ${!Number.isFinite(a.p)?"disabled":""}>Vender</button></td></tr>`).join("");
 $("portfolioRows").innerHTML=Object.entries(state.holdings).filter(([s,h])=>h.units>0).map(([s,h])=>{let a=find(s);return a?`<tr><td class="asset">${s}<small>${a.n}</small></td><td>${fmt(h.units,6)}</td><td>${money(h.avg,a.cur)}</td><td>${money(h.units*a.p,a.cur)}</td><td class="${a.p>=h.avg?"positive":"negative"}">${money((a.p-h.avg)*h.units,a.cur)}</td></tr>`:""}).join("")||`<tr><td colspan="5" class="muted">Todavía no tienes activos en cartera.</td></tr>`;
 $("signalCards").innerHTML=assets.map(a=>{let valid=a.source!=="Sin datos"&&Number.isFinite(a.p)&&Number.isFinite(a.c),type=!valid?"neutral":a.c>=1.5?"buy":a.c<=-1.5?"sell":"neutral",label=!valid?"Sin cotización verificada":type==="buy"?"Variación positiva":type==="sell"?"Variación negativa":"Sin señal clara";return `<article class="signal"><h3>${a.s} · ${a.n}</h3><span class="badge ${type}">${label}</span><p class="muted tiny">${valid?`Variación recibida: ${a.c>=0?"+":""}${fmt(a.c)}% · ${money(a.p,a.cur)}`:"No se calcula señal sin datos externos."}</p><button class="tradebtn" data-buy="${a.s}" ${!valid?"disabled":""}>Practicar compra</button></article>`}).join("");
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
  });

  const key=localStorage.getItem(APIKEY);
  let successes=0;

  const stockAssets=assets.filter(a=>a.td);
  if(!key){
    stockAssets.forEach(a=>a.error="Falta clave Twelve Data");
  }else{
    for(const a of stockAssets){
      try{
        const url=`https://api.twelvedata.com/quote?symbol=${encodeURIComponent(a.td)}&apikey=${encodeURIComponent(key)}`;
        const r=await fetch(url);
        if(!r.ok)throw new Error(`HTTP ${r.status}`);
        const j=await r.json();

        if(j.status==="error")throw new Error(j.message||"Error de Twelve Data");

        const rawPrice=j.close;
        const price=(rawPrice!==null&&rawPrice!==undefined&&String(rawPrice).trim()!=="")?Number(rawPrice):NaN;
        if(!Number.isFinite(price)||price<=0)throw new Error(j.message||"Respuesta sin cotización válida");

        // No interpretar un cambio ausente como 0%.
        const rawChange=j.percent_change;
        const change=(rawChange!==null&&rawChange!==undefined&&String(rawChange).trim()!=="")?Number(rawChange):null;
        a.p=price;
        a.c=Number.isFinite(change)?change:null;
        a.source="Twelve Data";
        a.updatedAt=j.datetime||new Date().toLocaleString("es-ES");
        a.error=null;
        successes++;
      }catch(e){
        a.p=null;
        a.c=null;
        a.source="Sin datos";
        a.updatedAt=null;
        a.error=e.message||"Cotización no disponible";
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
