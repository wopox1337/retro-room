import { bytes, maxMessage, object } from "./domain.ts";

export type Packet = Record<string, unknown>;
export const frame = (t: string, x: Packet = {}): Packet => ({ v: 1, t, ...x });
export function decode(value: unknown): Packet | undefined {
  if (typeof value !== "string" || bytes(value) > maxMessage) return;
  try {
    const m: unknown = JSON.parse(value);
    if (object(m)) return m;
  } catch {
    /* Invalid packet. */
  }
}
export function relayURL() {
  const fromEnv = import.meta.env.VITE_RELAY_URL as string | undefined;
  if (!fromEnv && location.protocol === "https:")
    throw Error("Сигналинг не настроен для этого сайта.");
  const url = new URL(fromEnv || "ws://127.0.0.1:8787/signal");
  if (
    (location.protocol === "https:" && url.protocol !== "wss:") ||
    !["ws:", "wss:"].includes(url.protocol)
  )
    throw Error("Для HTTPS требуется адрес WSS.");
  return url.href;
}
const servers = (v: unknown): v is RTCIceServer[] =>
  Array.isArray(v) &&
  v.length <= 8 &&
  v.every(
    (s) =>
      object(s) &&
      (typeof s.urls === "string" ||
        (Array.isArray(s.urls) && s.urls.every((u) => typeof u === "string"))),
  );
export async function rtcConfig(): Promise<RTCConfiguration> {
  const staticServers: unknown = JSON.parse(
    import.meta.env.VITE_ICE_SERVERS || "[]",
  );
  if (
    !servers(staticServers) ||
    staticServers.some((s) =>
      (typeof s.urls === "string" ? [s.urls] : s.urls).some(
        (u) => !u.startsWith("stun:") && !u.startsWith("stuns:"),
      ),
    )
  )
    throw Error("Неверная конфигурация STUN.");
  let iceServers = staticServers;
  const endpoint = import.meta.env.VITE_TURN_ENDPOINT as string | undefined;
  if (endpoint) {
    const url = new URL(endpoint, location.href);
    if (
      url.protocol !== "https:" &&
      !(location.protocol === "http:" && url.origin === location.origin)
    )
      throw Error("Для TURN требуется HTTPS.");
    const result = await fetch(url, {
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(5000),
    });
    if (!result.ok) throw Error("Не удалось получить параметры TURN.");
    const data: unknown = await result.json();
    if (!object(data) || !servers(data.iceServers))
      throw Error("Некорректный ответ TURN.");
    iceServers = [...iceServers, ...data.iceServers];
  }
  return {
    iceServers,
    iceTransportPolicy:
      import.meta.env.VITE_ICE_POLICY === "relay" ? "relay" : "all",
  };
}
export class Peer {
  pc: RTCPeerConnection;
  dc?: RTCDataChannel;
  ready = false;
  private localIce: RTCIceCandidateInit[] = [];
  private remoteIce: RTCIceCandidateInit[] = [];
  private iceReady = false;
  private closed = false;
  private outbound: { data: string; size: number; snapshot: boolean }[] = [];
  private queuedBytes = 0;
  private queuedOrdinaryBytes = 0;
  private timer: ReturnType<typeof setTimeout>;
  constructor(
    public readonly route: string,
    config: RTCConfiguration,
    private readonly callbacks: {
      signal: (type: string, data: Packet) => void;
      open: () => void;
      message: (message: Packet | undefined) => void;
      close: () => void;
    },
  ) {
    this.pc = new RTCPeerConnection(config);
    this.timer = setTimeout(() => this.close(), 18000);
    this.pc.onicecandidate = ({ candidate }) => {
      if (!candidate || this.closed) return;
      const ice = candidate.toJSON();
      if (this.iceReady) this.emit("ice", { ice });
      else if (this.localIce.length < 64) this.localIce.push(ice);
    };
    this.pc.ondatachannel = (e) => this.attach(e.channel);
    this.pc.onconnectionstatechange = () => {
      if (["failed", "closed"].includes(this.pc.connectionState)) this.close();
    };
  }
  private emit(type: string, data: Packet = {}) {
    if (!this.closed)
      this.callbacks.signal(type, { ...data, route: this.route });
  }
  private attach(channel: RTCDataChannel) {
    if (this.dc || channel.label !== "retro-room-v1") {
      channel.close();
      return;
    }
    this.dc = channel;
    channel.bufferedAmountLowThreshold = 64 * 1024;
    channel.onbufferedamountlow = () => this.drain();
    const opened = () => {
      if (this.ready || this.closed) return;
      this.ready = true;
      clearTimeout(this.timer);
      this.callbacks.open();
      this.emit("done");
    };
    channel.onopen = opened;
    if (channel.readyState === "open") queueMicrotask(opened);
    channel.onclose = channel.onerror = () => this.close();
    channel.onmessage = (e) => this.callbacks.message(decode(e.data));
  }
  async offer() {
    this.attach(this.pc.createDataChannel("retro-room-v1", { ordered: true }));
    await this.setLocal("offer");
  }
  async accept(sdp: string) {
    await this.setRemote("offer", sdp);
    await this.setLocal("answer");
  }
  async answer(sdp: string) {
    await this.setRemote("answer", sdp);
  }
  private async setLocal(type: "offer" | "answer") {
    const data =
      type === "offer"
        ? await this.pc.createOffer()
        : await this.pc.createAnswer();
    await this.pc.setLocalDescription(data);
    this.emit(type, { sdp: data.sdp });
    this.iceReady = true;
    for (const ice of this.localIce) this.emit("ice", { ice });
    this.localIce = [];
  }
  private async setRemote(type: "offer" | "answer", sdp: string) {
    await this.pc.setRemoteDescription({ type, sdp });
    const pending = this.remoteIce.splice(0);
    for (const ice of pending) await this.pc.addIceCandidate(ice);
  }
  async ice(value: RTCIceCandidateInit) {
    if (this.pc.remoteDescription) await this.pc.addIceCandidate(value);
    else if (this.remoteIce.length < 64) this.remoteIce.push(value);
  }
  send(value: Packet, snapshot = false) {
    const data = JSON.stringify(value);
    const size = bytes(data);
    if (this.closed || this.dc?.readyState !== "open") return false;
    if (
      size > maxMessage ||
      this.queuedBytes + size > 6 * 1024 * 1024 ||
      (!snapshot && this.queuedOrdinaryBytes + size > 256 * 1024)
    ) {
      this.close();
      return false;
    }
    this.outbound.push({ data, size, snapshot });
    this.queuedBytes += size;
    if (!snapshot) this.queuedOrdinaryBytes += size;
    this.drain();
    return !this.closed;
  }
  private drain() {
    const dc = this.dc;
    if (this.closed || dc?.readyState !== "open") return;
    try {
      while (this.outbound.length && dc.bufferedAmount <= 128 * 1024) {
        const next = this.outbound.shift()!;
        this.queuedBytes -= next.size;
        if (!next.snapshot) this.queuedOrdinaryBytes -= next.size;
        dc.send(next.data);
      }
    } catch {
      this.close();
    }
  }
  async path() {
    const stats = await this.pc.getStats();
    for (const item of stats.values()) {
      if (item.type === "transport" && item.selectedCandidatePairId) {
        const pair = stats.get(item.selectedCandidatePairId);
        if (!pair) continue;
        const types = [
          stats.get(pair.localCandidateId)?.candidateType,
          stats.get(pair.remoteCandidateId)?.candidateType,
        ];
        return types.includes("relay")
          ? "TURN relay"
          : types.some((t) => t === "srflx" || t === "prflx")
            ? "прямой ICE (NAT)"
            : "прямой ICE";
      }
    }
    return "WebRTC";
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.ready = false;
    clearTimeout(this.timer);
    this.outbound.length = 0;
    this.dc?.close();
    this.pc.close();
    this.callbacks.close();
  }
}
