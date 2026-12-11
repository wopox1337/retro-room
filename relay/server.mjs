import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import { createProtocol } from "./protocol.mjs";

export { proofBytes } from "./protocol.mjs";

export function createRelay({
  origins = ["http://127.0.0.1:5173", "http://localhost:5173"],
  ...options
} = {}) {
  const allowed = new Set(origins);
  const protocol = createProtocol(options);
  const server = createServer((req, res) => {
    res.writeHead(req.url === "/healthz" ? 200 : 404, {
      "content-type": "text/plain",
      "cache-control": "no-store",
    });
    res.end(req.url === "/healthz" ? "ok\n" : "not found\n");
  });
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 16 * 1024,
    perMessageDeflate: false,
  });
  server.on("upgrade", (req, socket, head) => {
    if (
      req.url !== "/signal" ||
      !allowed.has(req.headers.origin) ||
      !protocol.hasCapacity()
    ) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws));
  });
  wss.on("connection", protocol.attach);
  const ticker = setInterval(protocol.tick, 15_000).unref();
  return {
    server,
    wss,
    close: () =>
      new Promise((resolve) => {
        clearInterval(ticker);
        protocol.close();
        wss.close();
        server.close(resolve);
      }),
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const origins = process.env.ALLOWED_ORIGINS?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const relay = createRelay({ origins });
  const port = Number(process.env.PORT ?? 8787),
    host = process.env.HOST ?? "127.0.0.1";
  relay.server.listen(port, host, () =>
    console.info("Retro Room signaling relay ready on port " + port),
  );
  for (const event of ["SIGINT", "SIGTERM"])
    process.on(event, () => void relay.close());
}
