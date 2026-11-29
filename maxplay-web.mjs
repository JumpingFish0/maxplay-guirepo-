const BASE = "https://warezcdn.sbs";
const categories = ["filme","serie","anime","dorama","canais"];
const cache = new Map();
function json(data,status=200){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}})}
function arrayOf(value){
 if(Array.isArray(value)) return value;
 if(value && typeof value==="object") for(const key of ["items","data","results","list","ids","canais","filmes","series","animes","doramas","channels"]) {if(Array.isArray(value[key]))return value[key];if(value[key]&&typeof value[key]==="object"){const a=arrayOf(value[key]);if(a.length)return a;}}
 return [];
}
function safeImage(v){try{const u=new URL(String(v),BASE);return u.protocol==="https:"&&v?u.href:"";}catch{return "";}}
function normalize(x,cat){
 const o=typeof x==="object"&&x!==null?x:{id:x};
 const id=String(o.tmdb_id??o.tmdb??o.imdb_id??o.imdb??o.id??o.slug??"");
 if(!id || id==="[object Object]")return null;
 return {id,category:cat,name:String(o.title??o.titulo??o.name??o.nome??"Título "+id),poster:safeImage(o.poster??o.poster_url??o.image??o.logo??o.imagem??o.cover),description:String(o.description??o.overview??o.sinopse??""),year:String(o.year??o.ano??"")};
}
async function getList(cat){
 const saved=cache.get(cat);if(saved&&Date.now()-saved.at<300000)return saved.items;
 const u=new URL("/lista",BASE);u.searchParams.set("category",cat);u.searchParams.set("format","json");u.searchParams.set("type","tmdb");
 const res=await fetch(u,{headers:{Accept:"application/json"},signal:AbortSignal.timeout(12000)});
 if(!res.ok)throw Error("Provedor respondeu HTTP "+res.status);
 const data=await res.json();
 const items=arrayOf(data).map(x=>normalize(x,cat)).filter(Boolean);
 if(!items.length && !Array.isArray(data))throw Error("Formato de catálogo não confirmado");
 cache.set(cat,{at:Date.now(),items});return items;
}
export async function handleMaxPlay(req){
 const u=new URL(req.url);
 if(u.pathname==="/maxplay"||u.pathname==="/maxplay/")return new Response(PAGE,{headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-cache","X-Content-Type-Options":"nosniff"}});
 if(u.pathname==="/api/maxplay/catalog"){
 const cat=u.searchParams.get("category")||"filme";if(!categories.includes(cat))return json({error:"Categoria inválida"},400);
 try{const all=await getList(cat);const q=(u.searchParams.get("q")||"").toLocaleLowerCase("pt-BR");const filtered=q?all.filter(x=>x.name.toLocaleLowerCase("pt-BR").includes(q)||x.id===q):all;const offset=Math.max(0,Number(u.searchParams.get("offset"))||0);return json({items:filtered.slice(offset,offset+60),total:filtered.length,offset});}catch(e){return json({error:e.message||"Catálogo indisponível"},502);}
 }
 if(u.pathname==="/api/maxplay/play"){
 const base=process.env.MAXPLAY_LICENSED_PLAYER_BASE;
 if(!base)return json({error:"Configure um provedor de reprodução autorizado."},503);
 const id=u.searchParams.get("id")||"",cat=u.searchParams.get("category")||"";
 if(!categories.includes(cat)||! /^(?:tt)?[0-9]+$/.test(id)||cat==="canais")return json({error:"Título inválido"},400);
 try{const origin=new URL(base);if(origin.protocol!=="https:")throw Error();const type=cat==="filme"?"filme":"serie";const s=u.searchParams.get("season"),e=u.searchParams.get("episode");let path=type+"/"+id;if(type==="serie"&&/^\d+$/.test(s||"")&&/^\d+$/.test(e||""))path+="/"+s+"/"+e;return json({url:new URL(path,origin.href.replace(/\/?$/,"/")).href});}catch{return json({error:"Configuração inválida"},503);}
 }
 return null;
}
const PAGE = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Max Play</title><style>
*{box-sizing:border-box}body{margin:0;background:#090b10;color:#f5f7fb;font-family:system-ui,sans-serif}header{position:sticky;top:0;z-index:5;background:#0b0e14f5;padding:18px 5vw 12px;display:flex;gap:15px;flex-wrap:wrap;align-items:center}strong.brand{font-size:26px;font-weight:850;letter-spacing:-1px;color:#39baff}strong.brand span{color:#fff}input,button{font:inherit;border:0;border-radius:7px}input{padding:12px;background:#232832;color:white;min-width:0;flex:1}button{background:#252a34;color:white;padding:11px 16px;cursor:pointer}button:focus-visible,input:focus-visible{outline:3px solid #40baff}nav{display:flex;gap:8px;width:100%;overflow:auto}nav button{white-space:nowrap;background:transparent;color:#aab0bc}nav button.active{color:white;background:#203248;border-bottom:2px solid #39baff}.hero{min-height:290px;height:45vw;max-height:490px;display:flex;align-items:end;padding:5vw;background:linear-gradient(90deg,#090b10 15%,#0c213a90),radial-gradient(ellipse at right,#17457b,#090b10);background-size:cover;background-position:center}.hero h1{font-size:clamp(30px,5vw,62px);margin:0;line-height:1.1}.hero p{max-width:560px;color:#c9cdd7}.hero button,.primary{background:#32b4f5;color:#07101a;font-weight:700}main{padding:0 5vw 50px}h2{font-size:22px}.row{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(125px,17%);gap:12px;overflow:auto;padding:8px 2px 20px;scroll-snap-type:x proximity}.tile{padding:0;background:#161b25;text-align:left;overflow:hidden;scroll-snap-align:start;min-width:0}.art{aspect-ratio:2/3;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#202b3b,#10141c);color:#8a9db6;font-size:32px}.art img{width:100%;height:100%;object-fit:cover}.tile b{display:block;padding:9px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px}.status{color:#aab6c8;padding:12px 0}.status.error{color:#ffb3a9}dialog{background:#10151e;color:white;width:min(92vw,850px);border:1px solid #384255;border-radius:12px;padding:22px}dialog::backdrop{background:#000c}iframe{border:0;width:100%;aspect-ratio:16/9}#detail p{color:#b9c4d5}#detail h2{margin-top:12px}.close{float:right}footer{color:#738198;font-size:12px;padding:12px 5vw}@media(max-width:600px){header{padding:12px 4vw;gap:8px}.row{grid-auto-columns:36%}.hero{height:340px;padding:6vw}main{padding:0 4vw 40px}} </style></head><body>
<header><strong class="brand">MAX<span>PLAY</span></strong><input id="search" type="search" placeholder="Pesquisar títulos..." aria-label="Pesquisar títulos"><button id="history">Histórico</button><nav id="nav"></nav></header>
<section class="hero" id="hero"><div><p>SEU ENTRETENIMENTO EM UM SÓ LUGAR</p><h1>Max Play</h1><p>Explore filmes, séries, animes e TV ao vivo.</p><button id="heroBtn">Explorar catálogo</button></div></section>
<main id="main"><p class="status">Carregando catálogo...</p></main><footer>MAX PLAY • Catálogo de mídia • Reprodução conforme autorização do provedor.</footer>
<dialog id="detail"><button class="close" id="close">Fechar ×</button><h2 id="title"></h2><p id="desc"></p><div id="episode"></div><button class="primary" id="play">Assistir</button><p id="playStatus" role="status"></p><div id="frame"></div></dialog>
<script>
const cats=[["filme","Filmes"],["serie","Séries"],["anime","Animes"],["dorama","Doramas"],["canais","TV ao vivo"]];let current="all",search="",generation=0,selected=null;
const $=id=>document.getElementById(id),el=(tag,cls,txt)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(txt)e.textContent=txt;return e};
function nav(){ $("nav").replaceChildren();[["all","Recomendados"],...cats].forEach(([id,label])=>{const b=el("button",id===current?"active":"",label);b.onclick=()=>{current=id;nav();render()};$("nav").append(b)})}
async function load(cat,offset=0){const p=new URLSearchParams({category:cat,q:search,offset:String(offset)});const r=await fetch("/api/maxplay/catalog?"+p);const j=await r.json();if(!r.ok)throw Error(j.error||"Falha");return j}
function tile(x){const b=el("button","tile"),a=el("div","art","▶");if(x.poster){const img=el("img");img.src=x.poster;img.alt="";img.loading="lazy";img.onerror=()=>img.remove();a.replaceChildren(img)}b.append(a,el("b","",x.name));b.onclick=()=>show(x);return b}
async function render(){const token=++generation;$("main").replaceChildren();const list=current==="all"?cats:cats.filter(c=>c[0]===current);for(const [cat,label] of list){const section=el("section");section.append(el("h2","",label));const status=el("p","status","Carregando...");const row=el("div","row");section.append(status,row);$("main").append(section);let offset=0;const more=el("button","","Carregar mais");more.hidden=true;section.append(more);async function page(){more.disabled=true;try{const j=await load(cat,offset);if(token!==generation)return;j.items.forEach(x=>row.append(tile(x)));if(offset===0)status.textContent=j.items.length?"":"Nenhum título encontrado.";offset+=j.items.length;more.hidden=offset>=j.total;if(!j.items.length)more.hidden=true;if(j.items.length&&current==="all"&&cat==="filme"&&!search){const x=j.items[0];$("hero").querySelector("h1").textContent=x.name;$("hero").querySelector("p:nth-of-type(2)").textContent=x.description||"Explore o catálogo.";if(x.poster)$("hero").style.backgroundImage='linear-gradient(90deg,#090b10 10%,#090b1066),url('+JSON.stringify(x.poster)+')';$("heroBtn").onclick=()=>show(x)}}catch(e){status.className="status error";status.textContent=e.message;more.textContent="Tentar novamente";more.hidden=false}finally{more.disabled=false}}more.onclick=page;page()}}
function show(x){selected=x;$("title").textContent=x.name;$("desc").textContent=x.description||"Informações do catálogo";$("frame").replaceChildren();$("playStatus").textContent="";$("episode").replaceChildren();if(["serie","anime","dorama"].includes(x.category)){for(const [id,label] of [["season","Temporada"],["episodeNumber","Episódio"]]){const l=el("label","",label+" ");const i=el("input");i.type="number";i.min="1";i.value="1";i.id=id;l.append(i);$("episode").append(l)}}$("detail").showModal()}
$("play").onclick=async()=>{if(!selected)return;$("playStatus").textContent="Conectando...";try{const p=new URLSearchParams({category:selected.category,id:selected.id,season:$("season")?.value||"",episode:$("episodeNumber")?.value||""});const r=await fetch("/api/maxplay/play?"+p);const j=await r.json();if(!r.ok)throw Error(j.error);const f=el("iframe");f.src=j.url;f.allow="autoplay; fullscreen; encrypted-media";f.allowFullscreen=true;$("frame").replaceChildren(f);$("playStatus").textContent="";let h=JSON.parse(localStorage.getItem("maxplay-history")||"[]");h=[selected,...h.filter(x=>x.id!==selected.id||x.category!==selected.category)].slice(0,50);localStorage.setItem("maxplay-history",JSON.stringify(h))}catch(e){$("playStatus").textContent=e.message}};
$("close").onclick=()=>$("detail").close();$("detail").onclose=()=>$("frame").replaceChildren();$("history").onclick=()=>{generation++;$("main").replaceChildren(el("h2","","Histórico"));const row=el("div","row");try{JSON.parse(localStorage.getItem("maxplay-history")||"[]").forEach(x=>row.append(tile(x)))}catch{}$("main").append(row)};let timer;$("search").oninput=e=>{clearTimeout(timer);search=e.target.value.trim();timer=setTimeout(render,300)};$("heroBtn").onclick=()=>$("main").scrollIntoView({behavior:"smooth"});nav();render();
</script></body></html>`;
