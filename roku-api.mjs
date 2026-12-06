import {createHmac,randomBytes,timingSafeEqual} from "node:crypto";
const pending=new Map(), used=new Map(), limits=new Map(), history=new Map();
const reply=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
const html=(body,status=200)=>new Response('<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Max Play Roku</title><style>body{background:#111;color:#fff;font:18px system-ui;max-width:540px;margin:12vh auto;padding:24px}strong{font-size:32px;color:#47e98a;letter-spacing:3px}a{color:#47e98a}</style>'+body,{status,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"}});
const key=()=>process.env.MAXPLAY_ROKU_SIGNING_KEY||"";
const sign=(purpose,body)=>createHmac("sha256",key()).update(purpose+"."+body).digest("hex");
function verify(purpose,body,sig){if(!key()||typeof body!=="string"||body.length>2048||typeof sig!=="string"||!/^[a-f0-9]{64}$/.test(sig))return null; if(!timingSafeEqual(Buffer.from(sig,"hex"),Buffer.from(sign(purpose,body),"hex")))return null;try{return JSON.parse(Buffer.from(body,"base64url").toString("utf8"))}catch{return null}}
const now=()=>Math.floor(Date.now()/1000);
function clean(){for(const map of [pending,used,limits])for(const [k,v] of map)if(v.exp<=now())map.delete(k)}
function limit(id,max){const v=limits.get(id)||{exp:now()+60,n:0};v.n++;limits.set(id,v);return v.n<=max}
function mint(c){const body=Buffer.from(JSON.stringify({sub:c.sub,exp:Math.min(c.until,now()+43200)})).toString("base64url");return body+"."+sign("session",body)}
function token(t){if(typeof t!=="string")return null;const [body,sig,extra]=t.split(".");if(extra!==undefined)return null;const c=verify("session",body,sig);return c&&typeof c.sub==="string"&&c.exp>now()?c:null}
function https(v){try{const u=new URL(v);return u.protocol==="https:"&&!u.username&&!u.password?u.href:""}catch{return ""}}
function safeId(v){return typeof v==="string"&&/^[A-Za-z0-9_.:@+-]{1,300}$/.test(v)&&!v.includes("..")}
async function getJson(url,metadata=false,timeout=12000){
 let u=new URL(url),seen=new Set();const signal=AbortSignal.timeout(timeout);
 for(let i=0;i<5;i++){
  if(metadata&&(u.protocol!=="https:"||u.username||u.password||u.port||!["v3-cinemeta.strem.io","cinemeta-catalogs.strem.io"].includes(u.hostname)))throw Error("Redirecionamento de catálogo inválido.");
  if(seen.has(u.href))throw Error("Redirecionamento circular.");seen.add(u.href);
  const r=await fetch(u,{headers:{Accept:"application/json"},redirect:metadata?"manual":"error",signal});
  if(metadata&&[301,302,303,307,308].includes(r.status)){const l=r.headers.get("location");await r.body?.cancel();if(!l)throw Error("Catálogo sem destino.");u=new URL(l,u);continue;}
  if(!r.ok){await r.body?.cancel();throw Error("Fonte respondeu HTTP "+r.status);}
  const text=await r.text();if(text.length>6000000)throw Error("Resposta excede o limite.");try{return JSON.parse(text)}catch{throw Error("Fonte não retornou JSON.")}
 }throw Error("Limite de redirecionamentos.");
}
let memo, manifestTask;
async function readManifest(url,timeout=12000){
 if(!url)throw Error("Fonte Roku não configurada.");
 const m=await getJson(url,false,timeout);
 if(!m||!Array.isArray(m.resources))throw Error("Manifesto inválido.");
 const base=new URL(url);base.pathname=base.pathname.replace(/\/manifest\.json$/,"/");base.search="";base.hash="";
 return {url,base,m,exp:now()+300};
}
async function probePreferred(url){
 const a=await readManifest(url,5000);
 const types=Array.isArray(a.m.types)?a.m.types:[];
 const stream=a.m.resources.some(r=>typeof r==="string"?r==="stream":r?.name==="stream"&&(!r.types||r.types.includes("movie")));
 if(!types.includes("movie")||!stream)throw Error("Manifesto não declara filmes com reprodução.");
 const cat=movieCategories(a.m,"addon").find(c=>!c.searchRequired);
 const path=cat?"catalog/movie/"+encodeURIComponent(cat.id)+(cat.genre?"/genre="+encodeURIComponent(cat.genre):"")+".json":"catalog/movie/top.json";
 const d=await getJson(new URL(path,cat?a.base:"https://v3-cinemeta.strem.io/"),!cat,5000);
 const ids=(Array.isArray(d.metas)?d.metas:[]).map(x=>x?.id).filter(safeId).slice(0,3);
 if(!ids.length)throw Error("Catálogo sem títulos de teste.");
 const tests=await Promise.allSettled(ids.map(async id=>{
  const d=await getJson(new URL("stream/movie/"+encodeURIComponent(id)+".json",a.base),false,5000);
  return (Array.isArray(d.streams)?d.streams:[]).some(s=>s&&format(s));
 }));
 if(!tests.some(t=>t.status==="fulfilled"&&t.value))throw Error("Nenhuma fonte HLS/MP4 direta na amostra.");
 return a;
}
async function manifest(){
 const previous=https(process.env.MAXPLAY_ROKU_ADDON),preferred=https(process.env.MAXPLAY_ROKU_PREFERRED_ADDON);
 if(memo&&memo.exp>now())return memo;
 if(manifestTask)return manifestTask;
 manifestTask=(async()=>{
  if(preferred&&preferred!==previous){
   try{const a=await probePreferred(preferred);console.info("[Roku source] preferred ready: manifest, movie catalog and compatible sample source");return memo=a;}
   catch(e){console.warn("[Roku source] preferred rejected:",String(e?.message||"connection error").replace(/https?:\/\/\S+/g,"[URL]"),e?.cause?.code||"");}
  }
  const a=await readManifest(previous);
  console.info("[Roku source] existing source manifest loaded");
  return memo=a;
 })();
 try{return await manifestTask;}finally{manifestTask=null;}
}

const genrePt={"Action":"Ação","Adventure":"Aventura","Animation":"Animação","Comedy":"Comédia","Crime":"Crime","Documentary":"Documentários","Drama":"Drama","Family":"Família","Fantasy":"Fantasia","Horror":"Terror","Mystery":"Mistério","Romance":"Romance","Sci-Fi":"Ficção científica","Thriller":"Suspense","War":"Guerra","Western":"Faroeste","History":"História","Biography":"Biografia","Sport":"Esportes"};
function movieCategories(m,source){
 const out=[];
 for(const c of Array.isArray(m.catalogs)?m.catalogs:[]){
  if(!c||c.type!=="movie"||!safeId(c.id))continue;
  let required=false,search=false,searchRequired=false,skip=false,genres=[],genreRequired=false;
  for(const e of Array.isArray(c.extra)?c.extra:[]){
   if(!e)continue;
   if(e.name==="search"){search=true;searchRequired=!!e.isRequired;}
   else if(e.name==="skip")skip=true;
   else if(e.name==="genre"){genres=Array.isArray(e.options)?e.options.filter(g=>typeof g==="string"):[];genreRequired=!!e.isRequired;}
   else if(e.isRequired)required=true;
  }
  if(required)continue;
  const base={id:c.id,name:String(c.name??c.id),source,search,skip,searchRequired,genre:""};
  if(!genreRequired)out.push(base);
  for(const genre of genres.slice(0,30)){
   const prefix=source==="metadata"&&c.id==="year"?"Lançamentos ":source==="metadata"&&c.id==="top"?"":base.name+" · ";
   out.push({...base,genre,name:prefix+(genrePt[genre]??genre)});
  }
 }
 return out;
}
function cinemaCategories(){
 const y=Number(new Intl.DateTimeFormat("en",{year:"numeric",timeZone:"America/Sao_Paulo"}).format(new Date()));
 const genres=["Action","Adventure","Animation","Comedy","Crime","Documentary","Drama","Family","Fantasy","Horror","Mystery","Romance","Sci-Fi","Thriller","War","Western"];
 return {catalogs:[{type:"movie",id:"top",name:"Destaques",extra:[{name:"skip"},{name:"search"},{name:"genre",options:genres}]},{type:"movie",id:"year",name:"Lançamentos",extra:[{name:"genre",options:[y,y-1,y-2].map(String),isRequired:true},{name:"skip"}]}]};
}
function movies(m){const own=movieCategories(m,"addon");return own.length?own:movieCategories(cinemaCategories(),"metadata");}
function item(x){return {id:String(x.id||""),name:String(x.name||x.title||""),poster:https(x.poster),kind:"movie"}}
function format(s){const url=https(s.url);if(!url)return "";const ext=new URL(url).pathname.toLowerCase();const mime=String(s.mime||s.mimeType||"").toLowerCase(),f=String(s.format||s.type||"").toLowerCase();if(mime.startsWith("audio/")||/\.(mp3|aac|m4a|flac|wav|ogg|opus)$/.test(ext)||s.behaviorHints?.proxyHeaders)return "";if(ext.endsWith(".m3u8")||["hls","m3u8"].includes(f)||mime.includes("mpegurl"))return "hls";if(ext.endsWith(".mp4")||f==="mp4"||mime.startsWith("video/mp4"))return "mp4";return ""}

let liveMemo=null,liveTask=null;
async function liveCatalog(){
 if(liveMemo&&Date.now()-liveMemo.at<120000)return liveMemo;
 if(!liveTask)liveTask=(async()=>{
  const {xtreamApi}=await import("./xtream.mjs");
  const [cs,ls]=await Promise.all([xtreamApi({action:"get_live_categories"}),xtreamApi({action:"get_live_streams"})]);
  if(!Array.isArray(ls.data))throw Error("Catálogo Xtream indisponível.");
  const names=new Map((Array.isArray(cs.data)?cs.data:[]).map(c=>[String(c.category_id),String(c.category_name||"Outros").slice(0,120)]));
  const seen=new Set(),items=[];
  for(const r of ls.data){
   const id=String(r?.stream_id??"");if(!/^\d{1,18}$/.test(id)||seen.has(id))continue;
   seen.add(id);const categoryId=String(r.category_id||"other");
   items.push({id,name:String(r.name||"Canal").slice(0,200),poster:https(r.stream_icon),categoryId,category:names.get(categoryId)||"Outros",kind:"live"});
  }
  const groups=new Map();
  for(const c of items){const old=groups.get(c.categoryId)||{id:c.categoryId,name:c.category,count:0};old.count++;groups.set(c.categoryId,old);}
  const cats=[{id:"all",name:"Todos os canais",count:items.length},...groups.values()];
  return liveMemo={at:Date.now(),items,cats,ids:seen};
 })();
 try{return await liveTask;}finally{liveTask=null;}
}
async function liveAction(p){
 const data=await liveCatalog();
 if(p.action==="liveall")return reply({items:data.items,total:data.items.length});
 if(p.action==="livecats")return reply({catalogs:data.cats,total:data.items.length});
 if(p.action==="livechannels"){
  const id=String(p.id||"all"),q=String(p.q||"").trim().slice(0,150).toLowerCase();
  const offset=Math.max(0,Math.min(200000,Math.floor(Number(p.skip)||0)));
  const filtered=data.items.filter(c=>(id==="all"||c.categoryId===id)&&(!q||c.name.toLowerCase().includes(q)));
  const items=filtered.slice(offset,offset+100);return reply({items,more:offset+items.length<filtered.length,next:offset+items.length,total:filtered.length});
 }
 const id=String(p.id||"");
 if(!data.ids.has(id))return reply({error:"Canal indisponível. Atualize o catálogo."},404);
 const {xtreamPlaybackUrl}=await import("./xtream.mjs");
 const ref=await xtreamPlaybackUrl("live",id,"m3u8");
 if(!ref)return reply({error:"Não foi possível preparar o HLS."},502);
 const url=new URL(ref,"https://maxplay-guirepo.onrender.com").href;
 return reply({name:data.items.find(c=>c.id===id).name,streams:[{url,format:"hls"}]});
}

export async function handleRoku(req){
 const path=new URL(req.url).pathname;if(!["/roku-api.php","/roku-vincular"].includes(path))return null;
 if(req.method==="GET")return path==="/roku-api.php"?reply({ok:true,service:"Max Play Roku",configured:!!key()},200):html("<h1>Max Play Roku</h1><p>Gere seu código no site Max Play.</p>");
 if(req.method!=="POST")return reply({error:"Método inválido."},405);
 if(!key())return reply({error:"Configuração indisponível."},503);
 clean();
 try{
 const raw=await req.text();if(raw.length>32768)return reply({error:"Pedido muito grande."},413);
 if(path==="/roku-vincular"){
  const form=new URLSearchParams(raw),body=form.get("claim"),sig=form.get("signature"),c=verify("pair",body,sig);
  if(!c||!safeId(c.sub)||typeof c.until!=="number"||c.until<=now()||c.exp<=now()||c.exp>now()+180||!safeId(c.nonce)||used.has(c.nonce))return html("<h1>Código expirado</h1><p>Volte ao Max Play e gere outro.</p>",403);
  if(pending.size>=300)return html("<h1>Limite de vinculações</h1><p>Tente novamente em alguns minutos.</p>",429);
  used.set(c.nonce,{exp:c.exp});let code;do{code=randomBytes(5).toString("hex").toUpperCase()}while(pending.has(code));pending.set(code,{c,exp:Math.min(now()+600,c.until)});
  return html("<h1>Vincular Roku</h1><p>Digite este código no aplicativo:</p><p><strong>"+code+"</strong></p><p>Válido por até 10 minutos. Não compartilhe.</p>");
 }
 let p;try{p=JSON.parse(raw)}catch{return reply({error:"JSON inválido."},400)}
 if(!p||typeof p!=="object")return reply({error:"Pedido inválido."},400);
 if(p.action==="login"){
  const ip=(req.headers.get("x-forwarded-for")||"").split(",").pop().trim();if(!limit("ip:"+ip,12)||!limit("global",150))return reply({error:"Aguarde um minuto."},429);
  const code=String(p.code||"").trim().toUpperCase();const row=pending.get(code);if(!row||row.exp<=now())return reply({error:"Código inválido ou expirado. Gere outro no site."},401);
  pending.delete(code);return reply({ok:true,token:mint(row.c)});
 }
 const user=token(p.token);if(!user)return reply({error:"Sessão expirada. Vincule novamente."},401);
 if(p.action==="session"||p.action==="logout")return reply({ok:true});
 if(["liveall","livecats","livechannels","liveplay"].includes(p.action))return await liveAction(p);
 if(p.action==="history")return reply({items:history.get(user.sub)||[]});
 const a=await manifest(),cats=movies(a.m);
 if(p.action==="moviecats")return reply({catalogs:cats});
 if(p.action==="movies"){
  const skip=Math.max(0,Math.min(10000,Math.floor(Number(p.skip)||0)));
  const genre=typeof p.genre==="string"?p.genre:"",query=typeof p.q==="string"?p.q.slice(0,150).trim():"";
  const source=p.source==="cinemeta"?"metadata":p.source;
  const cat=cats.find(c=>c.source===source&&c.id===p.id&&c.genre===genre);
  if(!cat)return reply({error:"Categoria alterada. Abra novamente o menu Filmes."},400);
  if(cat.searchRequired&&!query)return reply({items:[],more:false,next:0});
  if(query&&!cat.search)return reply({error:"Pesquisa indisponível nesta categoria."},400);
  const extra=[];
  if(genre)extra.push("genre="+encodeURIComponent(genre));
  if(query)extra.push("search="+encodeURIComponent(query));
  if(skip&&cat.skip)extra.push("skip="+skip);
  const path="catalog/movie/"+encodeURIComponent(cat.id)+(extra.length?"/"+extra.join("&"):"")+".json";
  const isMeta=cat.source==="metadata";
  const url=new URL(path,isMeta?"https://v3-cinemeta.strem.io/":a.base);
  const d=await getJson(url,isMeta);
  const all=Array.isArray(d.metas)?d.metas:[],items=all.map(item).filter(x=>safeId(x.id)&&x.name);
  return reply({items,more:cat.skip&&items.length>0&&skip+items.length<=10000,next:skip+items.length});
 }
 if(p.action==="play"){
  if(!safeId(p.id)||p.kind!=="movie")return reply({error:"Filme inválido."},400);
  const d=await getJson(new URL("stream/movie/"+encodeURIComponent(p.id)+".json",a.base));const streams=(Array.isArray(d.streams)?d.streams:[]).map(s=>({url:https(s.url),format:format(s)})).filter(s=>s.url&&s.format).slice(0,20);
  if(!streams.length)return reply({error:"A fonte não forneceu HLS ou MP4 direto compatível."},404);
  const x=item({id:p.id,name:String(p.name||p.id).slice(0,300),poster:p.poster});if(history.size<1000||history.has(user.sub))history.set(user.sub,[x,...(history.get(user.sub)||[]).filter(y=>y.id!==x.id)].slice(0,100));
  return reply({streams,name:x.name});
 }
 return reply({error:"Rota inválida."},400);
 }catch(e){return reply({error:String(e.message||"Falha na API.").replace(/https?:\/\/\S+/g,"[URL]").slice(0,200)},502)}
}

if(process.env.MAXPLAY_ROKU_PREFERRED_ADDON){void manifest().catch(e=>console.warn("[Roku source] startup:",String(e?.message||"connection error").replace(/https?:\/\/\S+/g,"[URL]")));}
