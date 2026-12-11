import assert from "node:assert/strict";
import test from "node:test";
import { createRelay, proofBytes } from "../relay/server.mjs";
import { WebSocket } from "ws";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
const pkt = (t, data = {}) => JSON.stringify({ v: 1, t, ...data });
const once = (ws, event) =>
  new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error("timed out " + event)), 3000);
    ws.once(event, (...args) => {
      clearTimeout(timeout);
      resolve(args);
    });
  });
const send = (ws, t, data) => ws.send(pkt(t, data));
async function receive(ws, t) {
  const [raw] = await once(ws, "message");
  const p = JSON.parse(raw.toString());
  assert.equal(p.t, t);
  return p;
}
const keys = () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const spki = publicKey.export({ type: "spki", format: "der" });
  return {
    privateKey,
    room: createHash("sha256").update(spki).digest("base64url"),
    key: spki.toString("base64url"),
  };
};
const signature = (k, n) =>
  sign("sha256", proofBytes(k.room, n), {
    key: k.privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
test("relay enforces origin, P-256 ownership, single-use TTL, per-route role and close tombstone", async () => {
  let time = 0;
  const origin = "https://retro.invalid";
  const r = createRelay({ origins: [origin], ttl: 1000, now: () => time });
  await new Promise((resolve) => r.server.listen(0, "127.0.0.1", resolve));
  const url = "ws://127.0.0.1:" + r.server.address().port + "/signal";
  const connect = async () => {
    const ws = new WebSocket(url, { origin });
    await once(ws, "open");
    return ws;
  };
  try {
    const outside = new WebSocket(url, { origin: "https://other.invalid" });
    const response = await once(outside, "unexpected-response");
    assert.equal(response[1].statusCode, 403);
    response[1].resume();
    const h = await connect(),
      a = await connect(),
      b = await connect(),
      k = keys();
    send(h, "announce", { room: k.room, key: k.key });
    const challenge = await receive(h, "challenge");
    time = 1001;
    send(h, "proof", { signature: signature(k, challenge.nonce) });
    assert.equal((await receive(h, "error")).code, "proof");
    send(h, "announce", { room: k.room, key: k.key });
    const fresh = await receive(h, "challenge");
    send(h, "proof", { signature: signature(k, fresh.nonce) });
    await receive(h, "announced");
    send(a, "join", { room: k.room, name: "one" });
    const [wait, request] = await Promise.all([
      receive(a, "waiting"),
      receive(h, "request"),
    ]);
    assert.equal(wait.route, request.route);
    send(b, "decision", { route: request.route, accept: true });
    assert.equal((await receive(b, "error")).code, "role");
    send(a, "offer", { route: request.route, sdp: "not for guest" });
    assert.equal((await receive(a, "error")).code, "state");
    send(h, "decision", { route: request.route, accept: true });
    await receive(a, "accepted");
    send(h, "offer", { route: request.route, sdp: "test offer" });
    await receive(a, "offer");
    send(a, "answer", { route: request.route, sdp: "test answer" });
    await receive(h, "answer");
    send(a, "done", { route: request.route });
    send(h, "closeRoom");
    await once(h, "close");
    send(b, "join", { room: k.room, name: "late" });
    assert.equal((await receive(b, "error")).code, "room-closed");
  } finally {
    await r.close();
  }
});
