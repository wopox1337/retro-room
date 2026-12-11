import { createServer } from "node:http";
import {
  createHash,
  createPublicKey,
  randomBytes,
  randomUUID,
  verify,
} from "node:crypto";
import { pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";

const roomId = (x) => typeof x === "string" && /^[\w-]{43}$/.test(x);
const uid = (x) => typeof x === "string" && /^[0-9a-f-]{36}$/.test(x);
const str = (x, n) => typeof x === "string" && x.length > 0 && x.length <= n;
const nonce = () => randomBytes(32).toString("base64url");
export const proofBytes = (room, value) =>
  Buffer.from("retro-room:v1\n" + room + "\n" + value);
const packet = (socket, t, payload = {}) => {
  if (socket?.readyState !== 1) return;
  if (socket.bufferedAmount > 1024 * 1024) {
    socket.close(1013, "backpressure");
    return;
  }
  socket.send(JSON.stringify({ v: 1, t, ...payload }));
};
export function createRelay({
  origins = ["http://127.0.0.1:5173", "http://localhost:5173"],
  ttl = 15_000,
  routeTTL = 60_000,
  now = Date.now,
  maxSockets = 256,
} = {}) {
  const allowed = new Set(origins),
    peers = new Map(),
    hosts = new Map(),
    routes = new Map(),
    closed = new Map();
  const fail = (s, code) => packet(s, "error", { code });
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
      peers.size >= maxSockets
    ) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws));
  });
  const clear = (id, reason, notify = true) => {
    const r = routes.get(id);
    if (!r) return;
    routes.delete(id);
    if (notify) {
      packet(r.host, "routeEnd", { route: id, reason });
      packet(r.guest, "routeEnd", { route: id, reason });
    }
  };
  const clearSocket = (s) => {
    for (const [id, r] of routes)
      if (r.host === s || r.guest === s) clear(id, "disconnected");
  };
  const ticker = setInterval(() => {
    for (const [id, r] of routes) if (r.expires <= now()) clear(id, "timeout");
    for (const [room, expires] of closed)
      if (expires <= now()) closed.delete(room);
    for (const [s, p] of peers) {
      if (!p.alive) {
        s.terminate();
        continue;
      }
      p.alive = false;
      s.ping();
      if (p.challenge && p.challenge.expires <= now()) p.challenge = undefined;
      if (!p.room && !p.guest && now() - p.since > 60_000)
        s.close(1008, "idle");
    }
  }, 15_000).unref();
  wss.on("connection", (s) => {
    const p = { since: now(), credit: 60, last: now(), alive: true };
    peers.set(s, p);
    s.on("pong", () => (p.alive = true));
    s.on("error", () => s.terminate());
    s.on("close", () => {
      clearSocket(s);
      if (hosts.get(p.room) === s) hosts.delete(p.room);
      peers.delete(s);
    });
    s.on("message", (data, binary) => {
      if (binary) return fail(s, "invalid");
      const time = now();
      p.credit = Math.min(60, p.credit + Math.max(0, time - p.last) * 0.015);
      p.last = time;
      if (--p.credit < 0) {
        s.close(1008, "rate limit");
        return;
      }
      let m;
      try {
        m = JSON.parse(data.toString());
      } catch {
        return fail(s, "invalid");
      }
      if (!m || m.v !== 1 || typeof m.t !== "string") return fail(s, "version");
      if (m.t === "announce") {
        if (p.guest || p.room || !roomId(m.room) || !str(m.key, 160))
          return fail(s, "invalid");
        try {
          const raw = Buffer.from(m.key, "base64url");
          const key = createPublicKey({
            key: raw,
            type: "spki",
            format: "der",
          });
          if (
            key.asymmetricKeyType !== "ec" ||
            key.asymmetricKeyDetails?.namedCurve !== "prime256v1" ||
            key
              .export({ type: "spki", format: "der" })
              .toString("base64url") !== m.key ||
            createHash("sha256").update(raw).digest("base64url") !== m.room
          )
            throw Error();
          p.challenge = {
            room: m.room,
            key,
            nonce: nonce(),
            expires: time + ttl,
          };
          packet(s, "challenge", { nonce: p.challenge.nonce });
        } catch {
          fail(s, "identity");
        }
        return;
      }
      if (m.t === "proof") {
        const c = p.challenge;
        p.challenge = undefined;
        if (
          !c ||
          c.expires <= time ||
          p.guest ||
          p.room ||
          !str(m.signature, 86)
        )
          return fail(s, "proof");
        try {
          const sig = Buffer.from(m.signature, "base64url");
          if (
            sig.length !== 64 ||
            !verify(
              "sha256",
              proofBytes(c.room, c.nonce),
              { key: c.key, dsaEncoding: "ieee-p1363" },
              sig,
            )
          )
            throw Error();
        } catch {
          return fail(s, "proof");
        }
        const old = hosts.get(c.room);
        if (old && old !== s) {
          hosts.delete(c.room);
          clearSocket(old);
          packet(old, "superseded");
          old.close(1008, "superseded");
        }
        if ((closed.get(c.room) ?? 0) > time) return fail(s, "room-closed");
        p.room = c.room;
        hosts.set(c.room, s);
        packet(s, "announced");
        return;
      }
      if (m.t === "join") {
        if (
          p.room ||
          !roomId(m.room) ||
          !str(m.name, 80) ||
          ![...m.name].length ||
          [...m.name].length > 40 ||
          !m.name.trim() ||
          (m.recover !== undefined && !uid(m.recover))
        )
          return fail(s, "invalid");
        p.guest = true;
        const host = hosts.get(m.room);
        if (!host)
          return fail(
            s,
            (closed.get(m.room) ?? 0) > time ? "room-closed" : "host-offline",
          );
        if ([...routes.values()].some((r) => r.guest === s))
          return fail(s, "pending");
        if (
          [...routes.values()].filter((r) => r.host === host).length >= 24 ||
          routes.size >= 256
        )
          return fail(s, "full");
        const id = randomUUID();
        routes.set(id, {
          host,
          guest: s,
          room: m.room,
          stage: "pending",
          expires: time + routeTTL,
        });
        packet(s, "waiting", { route: id });
        packet(host, "request", {
          route: id,
          name: m.name.trim(),
          recover: m.recover,
        });
        return;
      }
      if (m.t === "closeRoom") {
        if (!p.room || hosts.get(p.room) !== s) return fail(s, "role");
        hosts.delete(p.room);
        closed.set(p.room, time + 24 * 60 * 60_000);
        if (closed.size > 1024) closed.delete(closed.keys().next().value);
        for (const [id, r] of routes) if (r.host === s) clear(id, "closed");
        s.close(1000, "closed");
        return;
      }
      if (!uid(m.route)) return fail(s, "route");
      const r = routes.get(m.route);
      if (!r) return;
      const host = r.host === s && hosts.get(r.room) === s,
        guest = r.guest === s;
      if (!host && !guest) return fail(s, "role");
      if (m.t === "done") {
        if (r.stage !== "answered") return fail(s, "state");
        clear(m.route, "done", false);
        return;
      }
      if (
        m.t === "decision" &&
        host &&
        r.stage === "pending" &&
        typeof m.accept === "boolean"
      ) {
        if (!m.accept) {
          clear(m.route, "denied");
          return;
        }
        r.stage = "accepted";
        r.expires = time + routeTTL;
        packet(r.guest, "accepted", { route: m.route });
        return;
      }
      if (
        (m.t === "offer" && host && r.stage === "accepted") ||
        (m.t === "answer" && guest && r.stage === "offered")
      ) {
        if (!str(m.sdp, 12000)) return fail(s, "invalid");
        r.stage = host ? "offered" : "answered";
        r.expires = time + routeTTL;
        packet(host ? r.guest : r.host, m.t, { route: m.route, sdp: m.sdp });
        return;
      }
      if (
        m.t === "ice" &&
        ((r.stage === "offered" && (host || guest)) || r.stage === "answered")
      ) {
        if (
          !m.ice ||
          !str(m.ice.candidate, 1000) ||
          !(m.ice.sdpMid === null || str(m.ice.sdpMid, 64)) ||
          !(
            m.ice.sdpMLineIndex === null ||
            (Number.isInteger(m.ice.sdpMLineIndex) &&
              m.ice.sdpMLineIndex >= 0 &&
              m.ice.sdpMLineIndex <= 64)
          )
        )
          return fail(s, "invalid");
        const { candidate, sdpMid, sdpMLineIndex } = m.ice;
        packet(host ? r.guest : r.host, "ice", {
          route: m.route,
          ice: { candidate, sdpMid, sdpMLineIndex },
        });
        return;
      }
      fail(s, "state");
    });
  });
  return {
    server,
    wss,
    close: () =>
      new Promise((resolve) => {
        clearInterval(ticker);
        for (const s of peers.keys()) s.terminate();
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
