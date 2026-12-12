// ==UserScript==
// @name         Panier Futé - Connecteur Intermarché
// @namespace    https://patrickrenaud2-svg.github.io/Panier-fute/
// @version      0.1.0
// @description  Recherche les produits et prix du Drive Intermarché sélectionné (lecture seule).
// @match        https://www.intermarche.com/*
// @match        https://patrickrenaud2-svg.github.io/Panier-fute/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addValueChangeListener
// @grant        GM_deleteValue
// @connect      www.intermarche.com
// @run-at       document-idle
// ==/UserScript==
(function(){
 'use strict';
 const APP_ORIGIN='https://patrickrenaud2-svg.github.io';
 const APP_SOURCE='panier-fute';
 const SCRIPT_SOURCE='panier-fute-intermarche-userscript';
 const STORE_KEY='pf_intermarche_store_context';
 const REQUEST_KEY='pf_intermarche_pending_request';
 const RESULT_KEY='pf_intermarche_pending_result';
 const onSite=location.hostname==='www.intermarche.com';
 const onApp=location.origin===APP_ORIGIN;
 if(!onSite&&!onApp)return;
 function getCookie(name){const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');const m=document.cookie.match(new RegExp('(?:^|; )'+escaped+'=([^;]*)'));return m?decodeURIComponent(m[1]):'';}
 function getStoreRef(){
  const raw=getCookie('itm_pdv');if(!raw){const fallback=localStorage.getItem('itm-store');return fallback?String(fallback).replace(/^\"|\"$/g,''):'';}
  try{const x=JSON.parse(raw);if(typeof x==='string')return x;return String(x.pdvRef||x.storeCode||x.ref||x.id||'');}
  catch(e){return String(raw).replace(/^"|"$/g,'');}
 }
 function headers(){
  const h={'Accept':'application/json','Content-Type':'application/json','X-ITM-USER-AGENT':navigator.userAgent,'X-RED-VERSION':'3','X-RED-DEVICE':'red_fo_desktop','X-IS-SERVER':'false','X-CALL-TRACE':'web','X-SERVICE-NAME':'produits','X-B3-SAMPLED':'1'};
  const device=getCookie('itm_device_id'),session=getCookie('itm_usid');
  if(device)h['X-ITM-DEVICE-FP']=device;if(session)h['X-ITM-SESSION-ID']=session;
  if(crypto&&crypto.randomUUID){h['X-B3-TRACEID']=crypto.randomUUID().replace(/-/g,'').slice(0,16);h['X-B3-SPANID']=crypto.randomUUID().replace(/-/g,'').slice(0,16);}
  return h;
 }
 function priceValue(v){if(typeof v==='number')return v;if(typeof v==='string'){const n=Number(v.replace(',','.').replace(/[^0-9.]/g,''));return Number.isFinite(n)?n:null;}if(v&&typeof v==='object')return priceValue(v.value??v.prix??v.montant);return null;}
 function normalizeProduct(p){
  const name=p.libelle||p.label||p.nom||p.name||'';
  const price=priceValue(p.prix??p.price??p.prixUnitaire);
  return {name:String(name),brand:String(p.marque||p.brand||''),packaging:String(p.conditionnement||p.uniteVente||p.format||p.unitePrixVente?.value||''),price,ean:String(p.produitEan13||p.idProduit||p.ean||''),available:p.dispoCataloguePdv!==false&&!(Number(p.stock)===0)};
 }
 function norm(s){return String(s||'').toLocaleLowerCase('fr').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,' ').trim();}
 const STOP=new Set(['de','du','des','la','le','les','et','au','aux','en','pour','avec','sans','un','une','g','kg','ml','cl']);
 function sizes(s){const out=[];const re=/(\d+(?:[.,]\d+)?)\s*(kg|g|l|cl|ml)\b/g;let m;while((m=re.exec(norm(s)))){let n=Number(m[1].replace(',','.')),u=m[2];if(u==='kg'){n*=1000;u='g';}if(u==='l'){n*=1000;u='ml';}if(u==='cl'){n*=10;u='ml';}out.push(u+':'+n);}return out;}
 function relevance(query,p){
  const q=norm(query),parts=norm([p.name,p.brand,p.packaging].join(' ')),qt=q.split(' ').filter(t=>t.length>1&&!STOP.has(t)&&!/^[0-9]+$/.test(t)),pt=new Set(parts.split(' '));let score=0;
  for(const t of qt)if(pt.has(t))score+=t.length>=6?3:2;
  const brand=norm(p.brand).split(' ').filter(Boolean);if(brand.length&&brand.every(t=>qt.includes(t)))score+=12;
  if(q&&parts.includes(q))score+=10;
  const qs=sizes(query),ps=sizes([p.name,p.packaging].join(' '));if(qs.length&&ps.length)score+=qs.some(x=>ps.includes(x))?12:-8;
  const long=qt.filter(t=>t.length>=4);if(long.length)score+=Math.round(10*long.filter(t=>pt.has(t)).length/long.length);
  if(p.price===null||p.price<=0)score-=10;if(!p.available)score-=4;return score;
 }
 async function runSearch(req){
  const context=GM_getValue(STORE_KEY,null);if(!context||!context.pdvRef)throw new Error('Drive Intermarché non mémorisé. Ouvre Intermarché, vérifie Isneauville et recharge cette page.');
  const url='https://www.intermarche.com/api/service/produits/v4/pdvs/'+encodeURIComponent(context.pdvRef)+'/products/byKeywordAndCategory';
  const response=await fetch(url,{method:'POST',credentials:'include',headers:headers(),body:JSON.stringify({keyword:req.query,page:1,size:30,filtres:[],tri:'pertinence',ordreTri:null,catalog:['PDV']})});
  if(response.status===401||response.status===403)throw new Error('Intermarché a refusé la recherche (connexion ou contrôle de sécurité). Recharge le site.');
  if(response.status===429)throw new Error('Intermarché limite temporairement les recherches. Attends un peu avant de réessayer.');
  if(!response.ok)throw new Error('Intermarché répond HTTP '+response.status+'.');
  const data=await response.json();const raw=Array.isArray(data.produits)?data.produits:(Array.isArray(data.products)?data.products:[]);
  const results=raw.map(normalizeProduct).filter(p=>p.name).map(p=>({...p,matchScore:relevance(req.query,p)})).sort((a,b)=>b.matchScore-a.matchScore||(a.price??9999)-(b.price??9999)).slice(0,3);
  return {ok:true,store:context.label||'Drive Intermarché sélectionné',results};
 }
 if(onSite){
  const pdvRef=getStoreRef();
  if(pdvRef)GM_setValue(STORE_KEY,{pdvRef,label:'Drive Intermarché sélectionné'});
  GM_addValueChangeListener(REQUEST_KEY,async(_key,_oldValue,req)=>{
   if(!req||!req.requestId||!req.query)return;
   try{const result=await runSearch(req);GM_setValue(RESULT_KEY,{requestId:req.requestId,...result});}
   catch(e){GM_setValue(RESULT_KEY,{requestId:req.requestId,ok:false,error:e.message||'Recherche Intermarché impossible.'});}
  });
 }
 if(onApp){
  window.postMessage({source:SCRIPT_SOURCE,type:'PF_INTERMARCHE_READY',version:'0.1.0'},APP_ORIGIN);
  GM_addValueChangeListener(RESULT_KEY,(_key,_oldValue,result)=>{
   if(result&&result.requestId)window.postMessage({source:SCRIPT_SOURCE,type:'PF_INTERMARCHE_RESULT',...result},APP_ORIGIN);
  });
  window.addEventListener('message',event=>{
   if(event.origin!==APP_ORIGIN)return;const d=event.data;
   if(!d||d.source!==APP_SOURCE||d.type!=='PF_INTERMARCHE_SEARCH'||!d.requestId||!d.query)return;
   window.postMessage({source:SCRIPT_SOURCE,type:'PF_INTERMARCHE_ACK',requestId:d.requestId},APP_ORIGIN);
   GM_setValue(REQUEST_KEY,{requestId:String(d.requestId),query:String(d.query)});
  });
 }
})();
