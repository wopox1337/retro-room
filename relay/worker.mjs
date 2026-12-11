/* global WebSocketPair */
import { EventEmitter } from "node:events";
import { DurableObject } from "cloudflare:workers";
import { createProtocol } from "./protocol.mjs";

function accepts(request, env) {
  return (
    request.headers.get("Upgrade")?.toLowerCase() === "websocket" &&
    (env.ALLOWED_ORIGINS || "")
      .split(",")
      .map((origin) => origin.trim())
      .includes(request.headers.get("Origin"))
  );
}

export default {
  fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === "/healthz" && request.method === "GET")
      return new Response("ok\n", { headers: { "cache-control": "no-store" } });
    if (path !== "/signal") return new Response("Not found", { status: 404 });
    if (!accepts(request, env)) {
      return new Response("Forbidden", { status: 403 });
    }
    return env.SIGNAL.get(env.SIGNAL.idFromName("retro-room-v1")).fetch(request);
  },
};

class Socket extends EventEmitter {
  constructor(ws) {
    super();
    this.ws = ws;
  }
  get readyState() {
    return this.ws.readyState;
  }
  get bufferedAmount() {
    return this.ws.bufferedAmount ?? 0;
  }
  send(payload) {
    try {
      this.ws.send(payload);
    } catch {
      this.terminate();
    }
  }
  close(code, reason) {
    if (this.ws.readyState < 2) this.ws.close(code, reason);
  }
  terminate() {
    this.close(1011, "transport");
  }
}

export class Signaling extends DurableObject {
  protocol = createProtocol();
  ticker;
  fetch(request) {
    if (!accepts(request, this.env) || !this.protocol.hasCapacity())
      return new Response("Forbidden", { status: 403 });
    const [remote, local] = Object.values(new WebSocketPair());
    const socket = new Socket(local);
    local.accept();
    this.protocol.attach(socket);
    if (!this.ticker) {
      this.ticker = setInterval(() => this.protocol.tick(), 15_000);
    }
    local.addEventListener("message", ({ data }) => {
      if (
        typeof data !== "string" ||
        new TextEncoder().encode(data).length > 16 * 1024
      ) {
        socket.close(1009, "message too large");
        return;
      }
      socket.emit("message", data, false);
    });
    local.addEventListener("close", ({ code, reason }) => {
      socket.emit("close");
      if (local.readyState < 3)
        local.close(code === 1000 || code >= 3000 ? code : 1011, reason);
      if (!this.protocol.active()) {
        clearInterval(this.ticker);
        this.ticker = undefined;
      }
    });
    local.addEventListener("error", () => socket.emit("error"));
    return new Response(null, { status: 101, webSocket: remote });
  }
}
