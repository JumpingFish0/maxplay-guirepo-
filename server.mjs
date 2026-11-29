import http from "node:http";
import { Readable } from "node:stream";
import { handleRequest } from "./addon.mjs";
import { handleMaxPlay } from "./maxplay-web.mjs";

const PORT = Number(process.env.PORT || 7000);
const HOST = process.env.HOST || "0.0.0.0";

const server = http.createServer(async (req, res) => {
  try {
    const hostHeader = req.headers.host || `127.0.0.1:${PORT}`;
    const url = `http://${hostHeader}${req.url || "/"}`;
    const webReq = new Request(url, {
      method: req.method,
      headers: req.headers
    });
    const webRes = await handleMaxPlay(webReq) || await handleRequest(webReq);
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
