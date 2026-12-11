import {
  apply,
  boardSchema,
  commandSchema,
  emptyBoard,
  maxPeople,
  maxSnapshot,
  name,
  object,
  revision,
  token,
  uuid,
  type Actor,
  type Board,
  type Command,
} from "./domain.ts";
import {
  base64,
  forgetHost,
  forgetMember,
  hostKeys,
  loadHost,
  loadMember,
  randomToken,
  saveHost,
  saveMember,
  sign,
  type Member,
} from "./storage.ts";
import { Room } from "./room.ts";
import {
  decode,
  frame,
  Peer,
  relayURL,
  rtcConfig,
  type Packet,
} from "./transport.ts";

type Request = {
  route: string;
  name: string;
  recover?: string;
  proof?: boolean;
};
type PeerRecord = {
  peer: Peer;
  request: Request;
  actor?: Member;
  credit: number;
  at: number;
  strikes: number;
  lastSeen: number;
  hello?: boolean;
  permitted?: boolean;
};
type Assemble = {
  size: number;
  rev: number;
  pieces: Uint8Array[];
  received: number;
};
export type View = {
  mode: "home" | "host" | "guest" | "closed";
  board: Board;
  me?: Actor;
  status: string;
  error: string;
  signal: boolean;
  editable: boolean;
  invite: string;
  ice: string;
  pending: Request[];
  people: Actor[];
  storagePaused: boolean;
};

const messages: Record<string, string> = {
  invalid: "Некорректная команда.",
  version: "Версия приложения не совпадает. Обновите страницу.",
  capacity: "Достигнут лимит доски.",
  full: "В комнате нет свободных мест.",
  forbidden: "Можно менять только свои объекты.",
  duplicate: "Этот объект уже есть.",
  missing: "Объект больше не существует.",
  storage: "Хранилище недоступно. Доска не изменилась; запись приостановлена.",
  closed: "Комната закрыта.",
  busy: "Слишком много команд. Попробуйте снова.",
  unsaved: "Действие не подтверждено. Черновик не отправляется автоматически.",
};
const errorCode = (error: unknown) =>
  error instanceof Error ? error.message : "invalid";
export const inviteRoom = (hash: string) =>
  /^#v1\.[A-Za-z0-9_-]{43}$/.test(hash) ? hash.slice(4) : "";
const invitation = (room: string) =>
  location.origin + location.pathname + "#v1." + room;
function canonical(cmd: Command): Command {
  const { id } = cmd;
  switch (cmd.kind) {
    case "add":
      return { kind: cmd.kind, id, column: cmd.column, text: cmd.text };
    case "update":
      return { kind: cmd.kind, id, text: cmd.text };
    case "move":
      return { kind: cmd.kind, id, column: cmd.column };
    case "remove":
    case "removeStroke":
      return { kind: cmd.kind, id };
    case "addStroke":
      return {
        kind: cmd.kind,
        id,
        points: cmd.points.map(([x, y]) => [
          Math.round(x * 1e4) / 1e4,
          Math.round(y * 1e4) / 1e4,
        ]),
      };
  }
}
const validActor = (a: unknown): a is Actor =>
  object(a) &&
  uuid(a.id) &&
  name(a.name) &&
  (a.host === undefined || typeof a.host === "boolean");

export class Session {
  view: View = {
    mode: "home",
    board: emptyBoard(),
    status: "Готово к запуску",
    error: "",
    signal: false,
    editable: false,
    invite: "",
    ice: "",
    pending: [],
    people: [],
    storagePaused: false,
  };
  room?: Room;
  readonly localOnly = import.meta.env.VITE_LOCAL_DEMO === "1";
  guestRoom = inviteRoom(location.hash);
  private guestName = "";
  private member?: Member;
  private ws?: WebSocket;
  private wsEpoch = 0;
  private hostPeers = new Map<string, PeerRecord>();
  private guestPeer?: Peer;
  private guestRoute = "";
  private negotiating = false;
  private bufferedIce: RTCIceCandidateInit[] = [];
  private waitTimer?: ReturnType<typeof setTimeout>;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private attempts = 0;
  private ending = false;
  private hostSignalStarted = false;
  private heartbeat: ReturnType<typeof setInterval>;
  private lockRelease?: () => void;
  private incoming?: Assemble;
  private lastPong = Date.now();
  private pendingCommands = new Map<string, (ok: boolean) => void>();
  private gotSnapshot = false;
  private publishedBoard: Board = emptyBoard();
  constructor(private readonly changed: (v: View) => void) {
    this.heartbeat = setInterval(() => this.pulse(), 1500);
    window.addEventListener("pagehide", this.dispose, { once: true });
  }
  private update(patch: Partial<View>) {
    this.view = { ...this.view, ...patch };
    this.changed(this.view);
  }
  private error(code: string) {
    this.update({ error: messages[code] || code });
  }
  private readonly dispose = () => {
    this.ending = true;
    clearInterval(this.heartbeat);
    clearTimeout(this.retryTimer);
    clearTimeout(this.waitTimer);
    this.ws?.close();
    for (const r of this.hostPeers.values()) r.peer.close();
    this.guestPeer?.close();
    this.lockRelease?.();
  };
  async init() {
    if (location.hash && !this.guestRoom)
      this.error("Ссылка приглашения недействительна.");
    try {
      if (this.guestRoom) {
        if (this.localOnly) return;
        this.member = await loadMember(this.guestRoom);
        if (this.member) await this.join(this.member.name);
        return;
      }
      const saved = await loadHost();
      if (saved && !saved.closed) {
        await this.acquire();
        this.host(saved);
      }
    } catch (e) {
      this.error(errorCode(e));
    }
  }
  private async acquire() {
    if (!navigator.locks) return;
    await new Promise<void>((resolve, reject) => {
      void navigator.locks
        .request("retro-room:host", { ifAvailable: true }, (lock) => {
          if (!lock) {
            reject(Error("Комната уже открыта в другой вкладке."));
            return;
          }
          return new Promise<void>((release) => {
            this.lockRelease = release;
            resolve();
          });
        })
        .catch(reject);
    });
  }
  async create(value: string) {
    if (!name(value) || this.room) return;
    try {
      await this.acquire();
      const keys = await hostKeys();
      const app = {
        v: 1 as const,
        ...keys,
        actor: { id: crypto.randomUUID(), name: value.trim(), host: true },
        board: emptyBoard(),
        members: [],
        receipts: [],
        closed: false,
      };
      await saveHost(app);
      this.host(app);
    } catch (e) {
      this.lockRelease?.();
      this.error(errorCode(e));
    }
  }
  private host(data: NonNullable<Session["room"]>["state"]) {
    this.room = new Room(data, saveHost);
    this.update({
      mode: "host",
      board: data.board,
      editable: true,
      me: data.actor,
      invite: this.localOnly ? "" : invitation(data.room),
      status: this.localOnly
        ? "Локальная доска"
        : "Подключение к сигналингу…",
      people: [data.actor],
    });
    if (!this.localOnly) this.connect();
  }
  async join(value: string) {
    if (this.localOnly || !name(value) || !this.guestRoom || this.room) return;
    this.guestName = value.trim();
    this.ending = false;
    this.update({
      mode: "guest",
      status: "Подключение к сигналингу…",
      error: "",
      editable: false,
    });
    this.reconnectNow();
  }
  reconnectNow() {
    clearTimeout(this.retryTimer);
    clearTimeout(this.waitTimer);
    if (this.ending) return;
    if (!this.room && this.guestPeer?.ready && this.view.editable) return;
    this.connect();
  }
  private sendSignal(t: string, data: Packet = {}) {
    if (this.ws?.readyState === WebSocket.OPEN)
      this.ws.send(JSON.stringify(frame(t, data)));
  }
  private connect() {
    if (this.ending) return;
    const epoch = ++this.wsEpoch;
    clearTimeout(this.waitTimer);
    this.ws?.close();
    this.ws = undefined;
    if (!this.room) {
      const old = this.guestPeer;
      this.guestPeer = undefined;
      old?.close();
      this.guestRoute = "";
      this.negotiating = false;
      this.bufferedIce = [];
      this.incoming = undefined;
    }
    let socket: WebSocket;
    try {
      socket = new WebSocket(relayURL());
    } catch (e) {
      this.error(errorCode(e));
      return;
    }
    this.ws = socket;
    this.waitTimer = setTimeout(() => {
      if (epoch === this.wsEpoch && socket.readyState === WebSocket.CONNECTING)
        socket.close();
    }, 10000);
    this.update({ signal: false });
    socket.onopen = () => {
      if (epoch !== this.wsEpoch) return;
      if (this.room) {
        const { room, key } = {
          room: this.room.state.room,
          key: this.room.state.publicKey,
        };
        this.sendSignal("announce", { room, key });
      } else
        this.sendSignal("join", {
          room: this.guestRoom,
          name: this.guestName,
          recover: this.member?.id,
        });
    };
    socket.onmessage = ({ data }) => {
      if (epoch !== this.wsEpoch) return;
      const m = decode(data);
      if (m?.v !== 1) return;
      void this.signal(m, epoch).catch((e) => {
        if (epoch === this.wsEpoch) {
          this.error(errorCode(e));
          if (!this.room) this.broken();
        }
      });
    };
    socket.onclose = () => {
      if (epoch !== this.wsEpoch || this.ending) return;
      this.update({ signal: false });
      if (this.room) {
        this.update({
          status: "Сигналинг недоступен. Открытые каналы работают.",
        });
        this.update({ pending: this.view.pending.filter((p) => p.proof) });
        this.retry();
      } else if (!this.guestPeer?.ready) {
        this.broken("Сигналинг недоступен. Переподключение…");
      }
    };
  }
  private retry() {
    clearTimeout(this.retryTimer);
    if (this.ending) return;
    const t = Math.min(10000, 700 * Math.pow(1.7, this.attempts++));
    this.retryTimer = setTimeout(() => this.connect(), t);
  }
  private async signal(m: Packet, epoch: number) {
    const t = m.t;
    if (t === "error") {
      if (!this.room && m.code === "room-closed") {
        this.ending = true;
        this.update({
          mode: "closed",
          signal: false,
          editable: false,
          status: messages.closed,
        });
        this.ws?.close();
        return;
      }
      if (!this.room && (m.code === "host-offline" || m.code === "full")) {
        this.broken(
          m.code === "full"
            ? messages.full
            : "Ведущий не в сети. Переподключение…",
        );
        return;
      }
      this.error(
        typeof m.code === "string" ? m.code : "Сигналинг отклонил запрос.",
      );
      return;
    }
    if (this.room) {
      if (t === "challenge" && token(m.nonce)) {
        const state = this.room.state;
        const signature = await sign(state.privateKey, state.room, m.nonce);
        if (epoch === this.wsEpoch) this.sendSignal("proof", { signature });
        return;
      }
      if (t === "announced") {
        this.hostSignalStarted = true;
        this.attempts = 0;
        this.update({ signal: true, status: "Комната открыта" });
        return;
      }
      if (t === "superseded") {
        this.ending = true;
        this.update({
          signal: false,
          editable: false,
          status: "Сессия ведущего заменена",
        });
        for (const r of this.hostPeers.values()) r.peer.close();
        return;
      }
      if (t === "request" && uuid(m.route) && name(m.name)) {
        if (
          this.hostPeers.size +
            this.view.pending.filter((p) => !p.proof).length >=
          maxPeople - 1
        ) {
          this.sendSignal("decision", { route: m.route, accept: false });
          return;
        }
        const request = {
          route: m.route,
          name: m.name,
          recover: uuid(m.recover) ? m.recover : undefined,
        };
        if (
          request.recover &&
          this.room.state.members.some((x) => x.id === request.recover)
        )
          await this.startPeer(request, false);
        else this.update({ pending: [...this.view.pending, request] });
        return;
      }
      if (!uuid(m.route)) return;
      const r = this.hostPeers.get(m.route);
      if (t === "answer" && r && typeof m.sdp === "string")
        await r.peer.answer(m.sdp);
      if (t === "ice" && r && object(m.ice)) await r.peer.ice(m.ice);
      if (t === "routeEnd") {
        this.update({
          pending: this.view.pending.filter(
            (x) => x.route !== m.route || x.proof,
          ),
        });
        if (r && !r.peer.ready) r.peer.close();
      }
      return;
    }
    if (t === "waiting" && uuid(m.route)) {
      this.guestRoute = m.route;
      this.update({ signal: true, status: "Ожидание одобрения ведущего…" });
      return;
    }
    if (m.route !== this.guestRoute) return;
    if (t === "accepted") {
      this.update({ status: "Установка канала WebRTC…" });
      clearTimeout(this.waitTimer);
      this.waitTimer = setTimeout(() => {
        if (!this.guestPeer?.ready)
          this.broken("Не удалось установить канал WebRTC. Переподключение…");
      }, 20000);
    }
    if (
      t === "offer" &&
      typeof m.sdp === "string" &&
      !this.guestPeer &&
      !this.negotiating
    ) {
      const sdp = m.sdp;
      this.negotiating = true;
      const config = await rtcConfig();
      if (epoch !== this.wsEpoch) return;
      const peer = new Peer(this.guestRoute, config, {
        signal: (s, x) => this.sendSignal(s, x),
        open: () => {
          this.lastPong = Date.now();
          this.update({ status: "Проверка доступа к доске…" });
          peer.send(frame("hello", { token: this.member?.token }));
          void peer
            .path()
            .then((ice) => {
              if (this.guestPeer === peer) this.update({ ice });
            })
            .catch(() => {});
        },
        message: (x) => this.guestMessage(x),
        close: () => {
          if (this.guestPeer === peer)
            this.broken("Связь с ведущим потеряна. Переподключение…");
        },
      });
      this.guestPeer = peer;
      await peer.accept(sdp);
      for (const ice of this.bufferedIce.splice(0)) await peer.ice(ice);
    }
    if (t === "ice" && object(m.ice)) {
      if (this.guestPeer) await this.guestPeer.ice(m.ice);
      else if (this.bufferedIce.length < 64) this.bufferedIce.push(m.ice);
    }
    if (t === "routeEnd") {
      if (m.reason === "denied" || m.reason === "closed") {
        this.ending = true;
        this.update({
          mode: "closed",
          signal: false,
          editable: false,
          status:
            m.reason === "closed" ? messages.closed : "Ведущий отклонил вход.",
        });
        this.ws?.close();
      } else if (!this.guestPeer?.ready)
        this.broken("Переговоры прервались. Переподключение…");
    }
  }
  async decide(route: string, accept: boolean) {
    const pending = this.view.pending.find((x) => x.route === route);
    if (!pending || !this.room) return;
    this.update({
      pending: this.view.pending.filter((x) => x.route !== route),
    });
    if (pending.proof) {
      const r = this.hostPeers.get(route);
      if (!r) return;
      if (!accept) {
        r.peer.send(frame("denied"));
        setTimeout(() => r.peer.close(), 100);
        return;
      }
      r.permitted = true;
      await this.admit(r, undefined);
      return;
    }
    if (!accept) {
      this.sendSignal("decision", { route, accept: false });
      return;
    }
    await this.startPeer(pending, true);
  }
  private async startPeer(request: Request, permitted: boolean) {
    if (!this.room || this.ending) return;
    if (this.hostPeers.size >= maxPeople - 1) {
      this.sendSignal("decision", { route: request.route, accept: false });
      return;
    }
    let cfg: RTCConfiguration;
    try {
      cfg = await rtcConfig();
    } catch (e) {
      this.error(errorCode(e));
      this.sendSignal("decision", { route: request.route, accept: false });
      return;
    }
    if (
      this.hostPeers.size >= maxPeople - 1 ||
      !this.view.signal ||
      this.ending
    ) {
      this.sendSignal("decision", { route: request.route, accept: false });
      return;
    }
    const peer = new Peer(request.route, cfg, {
      open: () => {},
      message: (m) => this.hostMessage(request.route, m),
      signal: (type, data) => this.sendSignal(type, data),
      close: () => {
        this.hostPeers.delete(request.route);
        this.update({
          pending: this.view.pending.filter((x) => x.route !== request.route),
        });
        this.roster();
      },
    });
    this.hostPeers.set(request.route, {
      peer,
      request,
      permitted,
      credit: 20,
      at: performance.now(),
      strikes: 0,
      lastSeen: Date.now(),
    });
    this.sendSignal("decision", { route: request.route, accept: true });
    try {
      await peer.offer();
    } catch {
      peer.close();
      this.error("Не удалось создать канал WebRTC.");
    }
  }
  private roster() {
    if (!this.room) return;
    const people: Actor[] = [
      this.room.state.actor,
      ...[...this.hostPeers.values()]
        .filter((x) => !!x.actor)
        .map((x) => ({ id: x.actor!.id, name: x.actor!.name })),
    ];
    this.update({ people });
    for (const r of this.hostPeers.values())
      if (r.actor) r.peer.send(frame("roster", { people }));
  }
  private async admit(r: PeerRecord, proof: unknown) {
    const room = this.room;
    if (!room || r.actor) return;
    try {
      await room.serial(async () => {
        if (!r.peer.ready || r.actor) return;
        let member = token(proof)
          ? room.state.members.find((x) => x.token === proof)
          : undefined;
        if (!member && !r.permitted) {
          if (!this.view.pending.some((p) => p.route === r.request.route))
            this.update({
              pending: [...this.view.pending, { ...r.request, proof: true }],
            });
          return;
        }
        if (!member) {
          if (room.state.members.length >= 512) throw Error("capacity");
          member = {
            id: crypto.randomUUID(),
            name: r.request.name,
            token: randomToken(),
          };
          await room.save({
            ...room.state,
            members: [...room.state.members, member],
          });
        }
        if (!r.peer.ready) return;
        for (const other of this.hostPeers.values())
          if (other !== r && other.actor?.id === member.id) other.peer.close();
        r.actor = member;
        r.peer.send(frame("welcome", { member }));
        this.snapshot(r.peer);
        this.roster();
      });
    } catch (e) {
      this.error(errorCode(e));
      r.peer.send(frame("rejected", { code: errorCode(e) }));
      setTimeout(() => r.peer.close(), 150);
    }
  }
  private snapshot(peer: Peer) {
    if (!this.room) return;
    const board = this.room.state.board;
    const data = new TextEncoder().encode(JSON.stringify(board));
    if (
      data.length > maxSnapshot ||
      !peer.send(
        frame("snapshotStart", { size: data.length, rev: board.rev }),
        true,
      )
    )
      return;
    for (let n = 0; n < data.length; n += 8192) {
      if (
        !peer.send(
          frame("snapshotChunk", {
            index: n / 8192,
            data: base64(data.subarray(n, n + 8192)),
          }),
          true,
        )
      )
        return;
    }
    peer.send(frame("snapshotEnd", { rev: board.rev }), true);
  }
  private hostMessage(route: string, m: Packet | undefined) {
    const r = this.hostPeers.get(route);
    if (!r) return;
    r.lastSeen = Date.now();
    const time = performance.now();
    r.credit = Math.min(20, r.credit + (time - r.at) * 0.01);
    r.at = time;
    if (--r.credit < 0) {
      if (++r.strikes >= 4) r.peer.close();
      else
        r.peer.send(
          frame("rejected", {
            commandId: uuid(m?.commandId) ? m.commandId : undefined,
            code: "busy",
          }),
        );
      return;
    }
    if (!m || m.v !== 1) {
      r.peer.send(
        frame("rejected", { code: m?.v === undefined ? "invalid" : "version" }),
      );
      return;
    }
    if (m.t === "ping") {
      r.peer.send(frame("pong"));
      return;
    }
    if (
      m.t === "hello" &&
      !r.hello &&
      (m.token === undefined || token(m.token))
    ) {
      r.hello = true;
      void this.admit(r, m.token);
      return;
    }
    if (!r.actor) {
      r.peer.send(frame("rejected", { code: "forbidden" }));
      return;
    }
    if (m.t === "resync") {
      void this.room?.serial(async () => {
        this.snapshot(r.peer);
      });
      return;
    }
    if (m.t === "command" && uuid(m.commandId) && commandSchema(m.command)) {
      void this.commit(r.actor, m.commandId, m.command, r);
      return;
    }
    r.peer.send(
      frame("rejected", {
        commandId: uuid(m.commandId) ? m.commandId : undefined,
        code: "invalid",
      }),
    );
  }
  private async commit(
    actor: Actor,
    commandId: string,
    command: Command,
    remote?: PeerRecord,
  ) {
    if (!this.room) return false;
    const room = this.room;
    const cleaned = canonical(command);
    return room.serial(async () => {
      try {
        const outcome = await room.apply(actor, commandId, cleaned);
        if (outcome.duplicate) {
          remote?.peer.send(
            frame("applied", {
              commandId,
              rev: outcome.revision,
              duplicate: true,
            }),
          );
          return true;
        }
        this.update({ board: room.state.board });
        for (const p of this.hostPeers.values())
          if (p.actor)
            p.peer.send(
              frame("applied", {
                commandId,
                rev: outcome.revision,
                actor: { id: actor.id, name: actor.name, host: !!actor.host },
                command: cleaned,
              }),
            );
        return true;
      } catch (e) {
        const code = errorCode(e);
        remote?.peer.send(frame("rejected", { commandId, code }));
        if (!remote || code === "storage") this.error(code);
        if (room.paused) this.pauseStorage();
        return false;
      }
    });
  }
  command(command: Command): Promise<boolean> {
    if (!this.view.editable || !commandSchema(command))
      return Promise.resolve(false);
    const id = crypto.randomUUID();
    if (this.room) return this.commit(this.room.state.actor, id, command);
    return new Promise((resolve) => {
      if (!this.guestPeer?.send(frame("command", { commandId: id, command }))) {
        resolve(false);
        return;
      }
      const timer = setTimeout(() => {
        this.pendingCommands.delete(id);
        this.error("unsaved");
        resolve(false);
      }, 8000);
      this.pendingCommands.set(id, (ok) => {
        clearTimeout(timer);
        resolve(ok);
      });
    });
  }
  private result(id: unknown, ok: boolean) {
    if (!uuid(id)) return;
    const cb = this.pendingCommands.get(id);
    this.pendingCommands.delete(id);
    cb?.(ok);
  }
  private guestMessage(m: Packet | undefined) {
    if (!m || m.v !== 1) {
      this.error("version");
      this.broken();
      return;
    }
    this.lastPong = Date.now();
    if (m.t === "pong") return;
    if (m.t === "storagePaused") {
      this.update({
        editable: false,
        status: "Ведущий восстанавливает локальное хранилище.",
      });
      return;
    }
    if (
      m.t === "welcome" &&
      object(m.member) &&
      uuid(m.member.id) &&
      name(m.member.name) &&
      token(m.member.token)
    ) {
      const member: Member = {
        id: m.member.id,
        name: m.member.name,
        token: m.member.token,
      };
      this.member = member;
      void saveMember(this.guestRoom, member).catch(() =>
        this.error(
          "Токен не сохранён; после перезагрузки понадобится новое одобрение.",
        ),
      );
      this.update({
        me: { id: member.id, name: member.name },
        status: "Получение снимка…",
      });
      return;
    }
    if (
      m.t === "snapshotStart" &&
      revision(m.rev) &&
      revision(m.size) &&
      m.size > 0 &&
      m.size <= maxSnapshot &&
      this.member
    ) {
      this.incoming = { rev: m.rev, size: m.size, pieces: [], received: 0 };
      this.update({ editable: false });
      return;
    }
    if (
      m.t === "snapshotChunk" &&
      this.incoming &&
      m.index === this.incoming.pieces.length &&
      typeof m.data === "string" &&
      m.data.length <= 10923 &&
      /^[A-Za-z0-9_-]+$/.test(m.data)
    ) {
      try {
        const a = Uint8Array.from(
          atob(m.data.replaceAll("-", "+").replaceAll("_", "/")),
          (c) => c.charCodeAt(0),
        );
        const b = this.incoming;
        b.received += a.length;
        if (
          b.received > b.size ||
          b.pieces.length >= 512 ||
          a.length !== Math.min(b.size - b.received + a.length, 8192)
        )
          throw Error();
        b.pieces.push(a);
        return;
      } catch {
        this.broken("Не удалось прочитать снимок. Переподключение…");
        return;
      }
    }
    if (
      m.t === "snapshotEnd" &&
      this.incoming &&
      m.rev === this.incoming.rev &&
      this.incoming.received === this.incoming.size
    ) {
      try {
        const b = this.incoming;
        this.incoming = undefined;
        const data = new Uint8Array(b.size);
        let pos = 0;
        for (const chunk of b.pieces) {
          data.set(chunk, pos);
          pos += chunk.length;
        }
        const board: unknown = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(data),
        );
        if (!boardSchema(board) || board.rev !== b.rev) throw Error();
        this.gotSnapshot = true;
        this.attempts = 0;
        this.publishedBoard = board;
        this.update({ board, editable: true, status: "Подключено по WebRTC" });
        return;
      } catch {
        this.broken("Не удалось проверить снимок. Переподключение…");
        return;
      }
    }
    if (
      m.t === "roster" &&
      Array.isArray(m.people) &&
      m.people.length <= maxPeople &&
      m.people.every(validActor)
    ) {
      this.update({ people: m.people });
      return;
    }
    if (m.t === "applied" && uuid(m.commandId) && revision(m.rev)) {
      this.result(m.commandId, true);
      if (m.duplicate === true || m.rev <= this.publishedBoard.rev) return;
      if (
        m.rev !== this.publishedBoard.rev + 1 ||
        !commandSchema(m.command) ||
        !validActor(m.actor) ||
        !this.view.editable
      ) {
        this.update({ editable: false, status: "Запрос нового снимка…" });
        this.guestPeer?.send(frame("resync"));
        return;
      }
      try {
        const board = apply(this.publishedBoard, m.actor, m.command);
        this.publishedBoard = board;
        this.update({ board });
      } catch {
        this.update({ editable: false });
        this.guestPeer?.send(frame("resync"));
      }
      return;
    }
    if (m.t === "rejected" && typeof m.code === "string") {
      this.result(m.commandId, false);
      this.error(m.code);
      return;
    }
    if (m.t === "kicked" || m.t === "closed" || m.t === "denied") {
      this.ending = true;
      this.member = undefined;
      void forgetMember(this.guestRoom).catch(() => {});
      this.guestPeer?.close();
      this.ws?.close();
      this.update({
        mode: "closed",
        signal: false,
        editable: false,
        status:
          m.t === "kicked"
            ? "Ведущий удалил вас из комнаты."
            : m.t === "denied"
              ? "Ведущий отклонил вход."
              : messages.closed,
      });
      return;
    }
    this.broken("Получено неверное сообщение. Переподключение…");
  }
  private broken(status?: string) {
    if (this.ending) return;
    clearTimeout(this.waitTimer);
    const wasPending = this.pendingCommands.size > 0;
    for (const id of this.pendingCommands.keys()) this.result(id, false);
    const old = this.guestPeer;
    this.guestPeer = undefined;
    old?.close();
    this.update({
      editable: false,
      ice: "",
      status: status ?? "Повторное подключение…",
      error: wasPending ? messages.unsaved : this.view.error,
    });
    this.retry();
  }
  private pulse() {
    if (this.ending) return;
    if (this.room) {
      if (
        !this.hostSignalStarted &&
        !this.view.signal &&
        this.ws?.readyState === WebSocket.CONNECTING
      )
        return;
      for (const r of this.hostPeers.values())
        if (r.peer.ready && Date.now() - r.lastSeen > 8000) r.peer.close();
    } else if (this.guestPeer?.ready) {
      if (Date.now() - this.lastPong > 6500) {
        this.broken("Связь с ведущим потеряна. Переподключение…");
        return;
      }
      this.guestPeer.send(frame("ping"));
    }
  }
  async remove(id: string) {
    const room = this.room;
    if (!room) return;
    try {
      await room.serial(async () => {
        await room.save({
          ...room.state,
          members: room.state.members.filter((x) => x.id !== id),
        });
        for (const r of this.hostPeers.values())
          if (r.actor?.id === id) {
            r.actor = undefined;
            r.peer.send(frame("kicked"));
            setTimeout(() => r.peer.close(), 120);
          }
        this.roster();
      });
    } catch (e) {
      this.error(errorCode(e));
      if (room.paused) this.pauseStorage();
    }
  }
  async closeRoom() {
    const room = this.room;
    if (!room) return;
    try {
      await room.serial(async () => {
        await room.save({ ...room.state, closed: true, members: [] });
        this.ending = true;
        clearTimeout(this.retryTimer);
        clearInterval(this.heartbeat);
        this.sendSignal("closeRoom");
        for (const r of this.hostPeers.values()) {
          r.peer.send(frame("closed"));
          setTimeout(() => r.peer.close(), 120);
        }
        this.update({
          mode: "closed",
          status: messages.closed,
          editable: false,
          signal: false,
          pending: [],
        });
        this.lockRelease?.();
      });
    } catch (e) {
      this.error(errorCode(e));
      if (room.paused) this.pauseStorage();
    }
  }
  async clear() {
    try {
      await forgetHost();
      this.dispose();
      location.assign(location.pathname);
    } catch (e) {
      this.error(errorCode(e));
    }
  }
  private pauseStorage() {
    if (this.view.storagePaused) return;
    this.update({ editable: false, storagePaused: true });
    for (const record of this.hostPeers.values())
      if (record.actor) record.peer.send(frame("storagePaused"));
  }
  async recoverStorage() {
    if (!this.room) return;
    try {
      const room = this.room;
      await room.serial(async () => {
        await room.recover();
        for (const record of this.hostPeers.values())
          if (record.actor) this.snapshot(record.peer);
      });
      this.update({ editable: true, storagePaused: false, error: "" });
    } catch (e) {
      this.error(errorCode(e));
    }
  }
  get hadBoard() {
    return this.gotSnapshot;
  }
}
