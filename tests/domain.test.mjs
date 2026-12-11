import assert from "node:assert/strict";
import test from "node:test";
import {
  apply,
  boardSchema,
  commandSchema,
  emptyBoard,
  markdown,
  maxMessage,
  bytes,
} from "../src/domain.ts";
import { memoryPair, Room } from "../src/room.ts";
import { signedBytes } from "../src/storage.ts";

const actor = () => ({ id: crypto.randomUUID(), name: "Тест" });
const add = (text = "Текст") => ({
  kind: "add",
  id: crypto.randomUUID(),
  column: "good",
  text,
});
const make = () => ({
  v: 1,
  actor: { ...actor(), host: true },
  board: emptyBoard(),
  members: [],
  receipts: [],
  closed: false,
});
test("host assigns authors; guest can move/edit only own cards; Markdown escapes HTML", () => {
  const anna = actor(),
    other = actor(),
    c = add("Привет <x> *z*");
  const b = apply(emptyBoard(), anna, {
    ...c,
    owner: other.id,
    name: "Ложная подпись",
  });
  assert.equal(b.cards[0].owner, anna.id);
  assert.throws(
    () => apply(b, other, { kind: "update", id: c.id, text: "Нет" }),
    /forbidden/,
  );
  assert.equal(
    apply(b, anna, { kind: "move", id: c.id, column: "try" }).cards[0].column,
    "try",
  );
  assert.equal(
    apply(b, { ...other, host: true }, { kind: "remove", id: c.id }).cards
      .length,
    0,
  );
  assert.match(markdown(b), /&lt;x&gt;/);
  assert.ok(boardSchema(b));
});
test("card length, point range, unknown command, UTF-8 size and 300-card cap", () => {
  assert.equal(commandSchema(add("x".repeat(2001))), false);
  for (const value of [
    [NaN, 0],
    [0, Infinity],
    [-1, 0],
    [0, 2],
    [0, 0, "extra"],
  ]) {
    assert.equal(
      commandSchema({
        kind: "addStroke",
        id: crypto.randomUUID(),
        points: [value],
      }),
      false,
    );
  }
  assert.equal(commandSchema({ kind: "role", id: crypto.randomUUID() }), false);
  assert.equal(bytes("я".repeat(8192)), maxMessage);
  let b = emptyBoard();
  const a = actor();
  for (let i = 0; i < 300; i++) b = apply(b, a, add());
  assert.throws(() => apply(b, a, add()), /capacity/);
});
test("revisions serialize and command receipts survive persisted restart", async () => {
  let saved = make();
  const persist = async (v) => {
    await new Promise((r) => setTimeout(r, 2));
    saved = structuredClone(v);
  };
  const room = new Room(saved, persist),
    a = saved.actor;
  const op = add(),
    id = crypto.randomUUID();
  await Promise.all([
    room.serial(() => room.apply(a, id, op)),
    room.serial(() => room.apply(a, id, op)),
  ]);
  assert.equal(saved.board.cards.length, 1);
  const restarted = new Room(saved, persist);
  assert.deepEqual(await restarted.apply(a, id, op), {
    duplicate: true,
    revision: 1,
  });
  assert.equal(restarted.state.board.rev, 1);
});
test("failed persistence never promotes board and blocks edits until successful retry", async () => {
  const state = make();
  let healthy = false;
  const room = new Room(state, async () => {
    if (!healthy) throw Error("quota");
  });
  await assert.rejects(
    room.apply(state.actor, crypto.randomUUID(), add()),
    /storage/,
  );
  assert.equal(room.state.board.rev, 0);
  assert.equal(room.paused, true);
  healthy = true;
  await assert.rejects(
    room.apply(state.actor, crypto.randomUUID(), add()),
    /storage/,
  );
  await room.recover();
  await room.apply(state.actor, crypto.randomUUID(), add());
  assert.equal(room.state.board.rev, 1);
});
test("memory link snapshots payloads without shared reference", () => {
  let got;
  const [a, b] = memoryPair(
    (x) => void x,
    (x) => (got = x),
  );
  const value = { x: 1 };
  assert.equal(a.send(value), true);
  value.x++;
  assert.deepEqual(got, { x: 1 });
  b.close();
  assert.equal(a.send({}), false);
});
test("proof domain separator and UTF-8 bytes are stable", () => {
  assert.equal(
    Buffer.from(signedBytes("ROOM", "NONCE")).toString("hex"),
    "726574726f2d726f6f6d3a76310a524f4f4d0a4e4f4e4345",
  );
});

test("Web Crypto verifies the fixed SPKI / P1363 relay proof vector", async () => {
  const decode = (s) => Buffer.from(s, "base64url");
  const spki = decode(
    "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE3hyoqvyqy4w8vjZHYr7vEQmGzkj730cey25GPW__BZhYe3I2DVCuooNHAiPskijjlFQR6U1deC9MFEBg4FzD1Q",
  );
  const room = "JLIULap3GsqqRy_oZhNb8zLwpPRfijluABXLSyBqpeY";
  const nonce = "ERERERERERERERERERERERERERERERERERERERERERE";
  const signature = decode(
    "NkzN3p2wuh2uwa2o6PCZywOFyEyhTUhRIHK32nHMg5JZqCQhQtzZD0tcQ7tdBe5SsgW8GOKsHzVKiD8x85h4mg",
  );
  assert.equal(
    Buffer.from(await crypto.subtle.digest("SHA-256", spki)).toString(
      "base64url",
    ),
    room,
  );
  const key = await crypto.subtle.importKey(
    "spki",
    spki,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const algorithm = { name: "ECDSA", hash: "SHA-256" };
  assert.equal(
    await crypto.subtle.verify(
      algorithm,
      key,
      signature,
      signedBytes(room, nonce),
    ),
    true,
  );
  assert.equal(
    await crypto.subtle.verify(
      algorithm,
      key,
      signature,
      signedBytes(room, nonce + "x"),
    ),
    false,
  );
});
