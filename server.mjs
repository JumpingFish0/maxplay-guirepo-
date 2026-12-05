import http from "node:http";
import { Readable } from "node:stream";
import { handleRequest } from "./addon.mjs";
import { handleMaxPlay } from "./maxplay-web.mjs";
import { handleRoku } from "./roku-api.mjs";


function vodReply(data,status=200){
 return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
}
async function vodRequest(url,origin,signal){
 const seen=new Set();
 for(let i=0;i<5;i++){
  if(url.origin!==origin||url.protocol!=="https:"||url.username||url.password||seen.has(url.href))throw Error("Redirecionamento externo ou circular; solicite ao provedor o manifesto HTTPS oficial.");
  seen.add(url.href);
  const r=await fetch(url,{redirect:"manual",signal,headers:{Accept:"application/json"}});
  if([301,302,303,307,308].includes(r.status)){
   let location=r.headers.get("location"); await r.body?.cancel();
   if(!location)throw Error("Redirecionamento sem destino.");
   if(location.startsWith("stremio://"))location="https://"+location.slice(10);
   url=new URL(location,url);continue;
  }
  if(!r.ok){await r.body?.cancel();throw Error("Provedor HTTP "+r.status);}
  const reader=r.body.getReader();let length=0;const parts=[];
  try{while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>5000000)throw Error("Resposta muito grande.");parts.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>{});}
  let data;try{data=JSON.parse(Buffer.concat(parts).toString("utf8"));}catch{throw Error("Provedor não retornou JSON.");}
  if(!data||typeof data!=="object")throw Error("JSON inválido.");
  return {data,url};
 }throw Error("Limite de redirecionamentos.");
}
let vodMemo=null;
async function handleVod(req){
 const u=new URL(req.url);
 if(u.pathname!=="/api/maxplay/vod/resource")return null;
 if(req.method!=="GET")return vodReply({error:"Método inválido."},405);
 const key=process.env.MAXPLAY_VOD_RELAY_KEY;
 if(!key||req.headers.get("authorization")!=="Bearer "+key)return vodReply({error:"Não autorizado."},401);
 const configured=process.env.MAXPLAY_VOD_ADDON;
 if(!configured)return vodReply({error:"Addon não configurado."},503);
 const path=u.searchParams.get("path")||"manifest.json";
 if(path!=="manifest.json"&&!/^(?:stream|meta|catalog)\/(?:movie|series)\/[A-Za-z0-9_.:%@-]{1,540}(?:\/[A-Za-z0-9_.:%@=&+-]{1,1200})?\.json$/.test(path))return vodReply({error:"Recurso inválido."},400);
 if(path.includes("..")||/%(?:2f|5c|2e)/i.test(path))return vodReply({error:"Recurso inválido."},400);
 const signal=AbortSignal.timeout(9500);
 try{
  const base=new URL(configured);if(base.protocol!=="https:"||base.username||base.password||base.search||base.hash)throw Error("Configuração inválida.");
  if(!vodMemo||vodMemo.config!==configured||Date.now()-vodMemo.at>300000){
   const url=new URL(base.href);if(!url.pathname.endsWith("/manifest.json"))url.pathname=url.pathname.replace(/\/+$/,"")+"/manifest.json";
   let result;try{result=await vodRequest(url,base.origin,signal);}catch(e){if(url.href===base.href||signal.aborted||!String(e.message).includes("HTTP 404"))throw e;result=await vodRequest(base,base.origin,signal);}
   if(typeof result.data.id!=="string"||!Array.isArray(result.data.resources))throw Error("Manifesto incompatível; use o endereço oficial fornecido pelo addon.");
   const manifestUrl=new URL(result.url.href);
   manifestUrl.pathname=manifestUrl.pathname.replace(/\/manifest\.json$/,"").replace(/\/+$/,"")+"/";manifestUrl.search="";manifestUrl.hash="";
   vodMemo={config:configured,at:Date.now(),base:manifestUrl,manifest:result.data};
  }
  if(path==="manifest.json")return vodReply(vodMemo.manifest);
  const result=await vodRequest(new URL(path,vodMemo.base),base.origin,signal);
  return vodReply(result.data);
 }catch(e){return vodReply({error:signal.aborted?"Tempo limite de conexão com addon.":String(e.message||"Falha no addon").replace(/https?:\/\/\S+/g,"[URL]")},502);}
}

const PORT = Number(process.env.PORT || 7000);
const HOST = process.env.HOST || "0.0.0.0";

const server = http.createServer(async (req, res) => {
  try {
    const hostHeader = req.headers.host || `127.0.0.1:${PORT}`;
    const url = `http://${hostHeader}${req.url || "/"}`;
    const rokuRoute = ["/roku-api.php","/roku-vincular"].includes(new URL(url).pathname);
    let requestBody;
    if (rokuRoute && req.method === "POST") {
      const chunks=[];let size=0;
      for await (const chunk of req) {
        size+=chunk.length;
        if(size>32768){res.writeHead(413,{"Content-Type":"application/json"});res.end('{"error":"Pedido muito grande."}');return;}
        chunks.push(chunk);
      }
      requestBody=Buffer.concat(chunks);
    }
    const webReq = new Request(url, {
      method: req.method,
      headers: req.headers,
      ...(requestBody !== undefined ? {body:requestBody} : {})
    });
    const webRes = (rokuRoute ? await handleRoku(webReq) : null) || await handleVod(webReq) || await handleMaxPlay(webReq) || await handleRequest(webReq);
    const outHeaders = {};
    webRes.headers.forEach((v, k) => {
      outHeaders[k] = v;
    });
    res.writeHead(webRes.status, outHeaders);
    if (req.method === "HEAD" || !webRes.body) {
      res.end();
      return;
    }

    // Preserve streaming responses (HLS/TS/MP4) instead of buffering the
    // entire media response in memory before sending it to the viewer.
    const body = Readable.fromWeb(webRes.body);
    body.on("error", (err) => {
      if (res.headersSent) res.destroy(err);
      else {
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Falha ao encaminhar a transmissão");
      }
    });
    body.pipe(res);
  } catch (err) {
    if (res.headersSent) {
      res.destroy(err);
      return;
    }
    res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: err?.message || "Internal error" }));
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[GuiRepo TV Addon] Running at http://127.0.0.1:${PORT}/manifest.json (bind=${HOST})`);
});
