const assets=[
{symbol:"SAN",name:"Banco Santander",market:"España",price:7.15,change:1.24},
{symbol:"IBE",name:"Iberdrola",market:"España",price:14.20,change:.62},
{symbol:"ITX",name:"Inditex",market:"España",price:48.30,change:-.38},
{symbol:"AAPL",name:"Apple",market:"Estados Unidos",price:228.50,change:.91},
{symbol:"NVDA",name:"NVIDIA",market:"Estados Unidos",price:142.70,change:2.14},
{symbol:"MSFT",name:"Microsoft",market:"Estados Unidos",price:415.20,change:-.22},
{symbol:"ASML",name:"ASML",market:"Europa",price:682.00,change:1.05},
{symbol:"SAP",name:"SAP",market:"Europa",price:224.10,change:.47},
{symbol:"AIR",name:"Airbus",market:"Europa",price:169.80,change:-.61},
{symbol:"BTC",name:"Bitcoin",market:"Criptomonedas",price:86500,change:1.80},
{symbol:"ETH",name:"Ethereum",market:"Criptomonedas",price:2920,change:-.75},
{symbol:"SOL",name:"Solana",market:"Criptomonedas",price:185,change:3.12}
];
let cash=10000, holdings={}, alerts=[], activity=[];
const euro=n=>n.toLocaleString("es-ES",{style:"currency",currency:"EUR"});
function render(){
 const filter=document.querySelector("#market").value;
 document.querySelector("#assets").innerHTML=assets.filter(a=>filter==="Todos"||a.market===filter).map(a=>`<tr><td><b>${a.symbol}</b><br><span class="muted">${a.name}</span></td><td>${a.market}</td><td>${euro(a.price)}</td><td class="${a.change>=0?'positive':'negative'}">${a.change>0?'+':''}${a.change.toFixed(2)}%</td><td><button onclick="trade('${a.symbol}','buy')">Comprar</button><button class="sell" onclick="trade('${a.symbol}','sell')">Vender</button></td></tr>`).join("");
 const value=Object.entries(holdings).reduce((s,[sym,h])=>s+h.qty*assets.find(a=>a.symbol===sym).price,0);
 const cost=Object.values(holdings).reduce((s,h)=>s+h.qty*h.avg,0);
 document.querySelector("#cash").textContent=euro(cash);document.querySelector("#portfolio").textContent=euro(value);
 const pnl=value-cost;document.querySelector("#pnl").textContent=euro(pnl);document.querySelector("#pnl").className=pnl>=0?"positive":"negative";
 document.querySelector("#holdings").innerHTML=Object.entries(holdings).length?Object.entries(holdings).map(([sym,h])=>`<div class="item"><b>${sym}</b> · ${h.qty} unidades · ${euro(h.qty*assets.find(a=>a.symbol===sym).price)}</div>`).join(""):"Todavía no tienes activos.";
 document.querySelector("#alertAsset").innerHTML=assets.map(a=>`<option value="${a.symbol}">${a.symbol}</option>`).join("");
 document.querySelector("#alerts").innerHTML=alerts.map(a=>`<div class="item">${a.symbol}: ${a.condition==="above"?"supera":"baja de"} ${euro(a.target)} <button class="sell" onclick="removeAlert(${a.id})">Quitar</button></div>`).join("")||'<p class="muted">No hay alertas.</p>';
 document.querySelector("#activity").innerHTML=activity.slice().reverse().map(x=>`<div class="item">${x}</div>`).join("")||"Sin actividad todavía.";
}
function trade(sym,side){
 const a=assets.find(x=>x.symbol===sym),qty=Number(prompt((side==="buy"?"¿Cuántas unidades quieres comprar de ":"¿Cuántas unidades quieres vender de ")+sym+"?"));
 if(!Number.isFinite(qty)||qty<=0)return;
 if(side==="buy"){const total=qty*a.price;if(total>cash){alert("Saldo insuficiente.");return;}const h=holdings[sym]||{qty:0,avg:0};h.avg=(h.avg*h.qty+total)/(h.qty+qty);h.qty+=qty;holdings[sym]=h;cash-=total;}
 else{const h=holdings[sym];if(!h||h.qty<qty){alert("No tienes suficientes unidades.");return;}h.qty-=qty;cash+=qty*a.price;if(!h.qty)delete holdings[sym];}
 activity.push(`${side==="buy"?"Compra":"Venta"}: ${qty} ${sym} a ${euro(a.price)}`);render();
}
function removeAlert(id){alerts=alerts.filter(a=>a.id!==id);render();}
document.querySelector("#market").addEventListener("change",render);
document.querySelector("#addAlert").addEventListener("click",()=>{const target=Number(document.querySelector("#target").value);if(!target||target<=0){alert("Introduce un precio válido.");return;}const sym=document.querySelector("#alertAsset").value,condition=document.querySelector("#condition").value;alerts.push({id:Date.now(),symbol:sym,condition,target});activity.push(`Alerta creada para ${sym} a ${euro(target)}.`);document.querySelector("#target").value="";render();});
render();