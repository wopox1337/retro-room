import {
  apply,
  bytes,
  maxSnapshot,
  type Actor,
  type Command,
} from "./domain.ts";
import type { HostRoom } from "./storage.ts";
export interface Link {
  send(v: unknown): boolean;
  close(): void;
}
export function memoryPair(
  a: (v: unknown) => void,
  b: (v: unknown) => void,
): [Link, Link] {
  let closed = false;
  const link = (fn: (v: unknown) => void): Link => ({
    send(v) {
      if (closed) return false;
      fn(structuredClone(v));
      return true;
    },
    close() {
      closed = true;
    },
  });
  return [link(b), link(a)];
}
export class Room {
  private queue: Promise<unknown> = Promise.resolve();
  paused = false;
  state: HostRoom;
  private readonly persist: (v: HostRoom) => Promise<unknown>;
  constructor(state: HostRoom, persist: (v: HostRoom) => Promise<unknown>) {
    this.state = state;
    this.persist = persist;
  }
  serial<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task);
    this.queue = next.catch(() => {});
    return next;
  }
  async save(next: HostRoom) {
    if (this.paused) throw Error("storage");
    try {
      await this.persist(next);
    } catch {
      this.paused = true;
      throw Error("storage");
    }
    this.state = next;
  }
  async recover() {
    await this.persist(this.state);
    this.paused = false;
  }
  async apply(actor: Actor, commandId: string, command: Command) {
    if (this.state.closed) throw Error("closed");
    if (!actor.host && !this.state.members.some((m) => m.id === actor.id))
      throw Error("forbidden");
    const key = actor.id + ":" + commandId;
    const record = this.state.receipts.find((r) => r[0] === key);
    if (record) return { duplicate: true, revision: record[1] };
    const board = apply(this.state.board, actor, command);
    if (bytes(JSON.stringify(board)) > maxSnapshot) throw Error("capacity");
    await this.save({
      ...this.state,
      board,
      receipts: [...this.state.receipts.slice(-1023), [key, board.rev]],
    });
    return { duplicate: false, revision: board.rev };
  }
}
