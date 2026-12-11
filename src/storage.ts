import type { Actor, Board } from "./domain.ts";
export type Member = { id: string; name: string; token: string };
export type HostRoom = {
  v: 1;
  room: string;
  publicKey: string;
  privateKey: CryptoKey;
  actor: Actor;
  board: Board;
  members: Member[];
  receipts: [string, number][];
  closed: boolean;
};
function request<T>(
  mode: IDBTransactionMode,
  work: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((ok, no) => {
    const opening = indexedDB.open("retro-room-v1", 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore("rooms");
    opening.onerror = opening.onblocked = () => no(Error("storage"));
    opening.onsuccess = () => {
      const db = opening.result,
        tx = db.transaction("rooms", mode),
        req = work(tx.objectStore("rooms"));
      tx.oncomplete = () => {
        db.close();
        ok(req.result);
      };
      tx.onabort = tx.onerror = () => {
        db.close();
        no(Error("storage"));
      };
    };
  });
}
export const loadHost = () =>
  request<HostRoom | undefined>("readonly", (s) => s.get("host"));
export const saveHost = (v: HostRoom) =>
  request("readwrite", (s) => s.put(v, "host"));
export const forgetHost = () => request("readwrite", (s) => s.delete("host"));
export const loadMember = (r: string) =>
  request<Member | undefined>("readonly", (s) => s.get("member:" + r));
export const saveMember = (r: string, v: Member) =>
  request("readwrite", (s) => s.put(v, "member:" + r));
export const forgetMember = (r: string) =>
  request("readwrite", (s) => s.delete("member:" + r));
export const base64 = (x: ArrayBuffer | Uint8Array) =>
  btoa(
    String.fromCharCode(
      ...new Uint8Array(
        x instanceof Uint8Array
          ? x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength)
          : x,
      ),
    ),
  )
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
export const randomToken = () =>
  base64(crypto.getRandomValues(new Uint8Array(32)));
export const signedBytes = (room: string, nonce: string) =>
  new TextEncoder().encode("retro-room:v1\n" + room + "\n" + nonce);
export async function hostKeys() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const spki = await crypto.subtle.exportKey("spki", pair.publicKey);
  return {
    privateKey: pair.privateKey,
    publicKey: base64(spki),
    room: base64(await crypto.subtle.digest("SHA-256", spki)),
  };
}
export const sign = async (key: CryptoKey, r: string, n: string) =>
  base64(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      signedBytes(r, n),
    ),
  );
