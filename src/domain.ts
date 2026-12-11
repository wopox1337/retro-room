export const columns = ["good", "hard", "try"] as const;
export const labels = {
  good: "Что получилось",
  hard: "Что мешало",
  try: "Что попробуем",
};
export type Column = (typeof columns)[number];
export type Point = [number, number];
export type Actor = { id: string; name: string; host?: boolean };
export type Author = { id: string; owner: string; name: string };
export type Card = Author & { column: Column; text: string };
export type Stroke = Author & { points: Point[] };
export type Board = { rev: number; cards: Card[]; strokes: Stroke[] };
export type Command =
  | { kind: "add"; id: string; column: Column; text: string }
  | { kind: "update"; id: string; text: string }
  | { kind: "move"; id: string; column: Column }
  | { kind: "remove" | "removeStroke"; id: string }
  | { kind: "addStroke"; id: string; points: Point[] };
export const maxMessage = 16384,
  maxSnapshot = 4194304,
  maxPeople = 12;
export const emptyBoard = (): Board => ({ rev: 0, cards: [], strokes: [] });
export const bytes = (s: string) => new TextEncoder().encode(s).length;
export const object = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === "object" && !Array.isArray(x);
export const uuid = (x: unknown): x is string =>
  typeof x === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    x,
  );
export const token = (x: unknown): x is string =>
  typeof x === "string" && /^[\w-]{43}$/.test(x);
export const name = (x: unknown): x is string =>
  typeof x === "string" && !!x.trim() && [...x].length <= 40;
export const cardText = (x: unknown): x is string =>
  typeof x === "string" && !!x.trim() && [...x].length <= 2000;
export const column = (x: unknown): x is Column => columns.some((v) => v === x);
const coordinate = (x: unknown) =>
  typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 1;
export const points = (x: unknown): x is Point[] =>
  Array.isArray(x) &&
  x.length > 0 &&
  x.length <= 512 &&
  x.every((p) => Array.isArray(p) && p.length === 2 && p.every(coordinate));
export const revision = (x: unknown): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
export const boardSchema = (x: unknown): x is Board =>
  object(x) &&
  revision(x.rev) &&
  Array.isArray(x.cards) &&
  x.cards.length <= 300 &&
  x.cards.every(
    (c) =>
      object(c) &&
      uuid(c.id) &&
      uuid(c.owner) &&
      name(c.name) &&
      column(c.column) &&
      cardText(c.text),
  ) &&
  Array.isArray(x.strokes) &&
  x.strokes.length <= 300 &&
  x.strokes.every(
    (s) =>
      object(s) &&
      uuid(s.id) &&
      uuid(s.owner) &&
      name(s.name) &&
      points(s.points),
  );
export function commandSchema(x: unknown): x is Command {
  if (!object(x) || !uuid(x.id)) return false;
  switch (x.kind) {
    case "add":
      return column(x.column) && cardText(x.text);
    case "update":
      return cardText(x.text);
    case "move":
      return column(x.column);
    case "addStroke":
      return points(x.points);
    case "remove":
    case "removeStroke":
      return true;
    default:
      return false;
  }
}
export function apply(board: Board, actor: Actor, cmd: Command): Board {
  if (!commandSchema(cmd)) throw Error("invalid");
  const { cards, strokes } = board;
  const { id, kind } = cmd;
  const entity = (
    kind === "addStroke" || kind === "removeStroke" ? strokes : cards
  ).find((o) => o.id === id);
  const next = { ...board, rev: board.rev + 1 };
  if (kind === "add" || kind === "addStroke") {
    if (entity) throw Error("duplicate");
    if ((kind === "add" ? cards : strokes).length >= 300)
      throw Error("capacity");
    const a = { id, owner: actor.id, name: actor.name };
    if (kind === "add")
      next.cards = [
        ...cards,
        { ...a, column: cmd.column, text: cmd.text.trim() },
      ];
    else
      next.strokes = [
        ...strokes,
        {
          ...a,
          points: cmd.points.map(([x, y]) => [
            Math.round(x * 1e4) / 1e4,
            Math.round(y * 1e4) / 1e4,
          ]),
        },
      ];
  } else {
    if (!entity) throw Error("missing");
    if (!actor.host && entity.owner !== actor.id) throw Error("forbidden");
    if (kind === "remove") next.cards = cards.filter((c) => c.id !== id);
    if (kind === "removeStroke")
      next.strokes = strokes.filter((s) => s.id !== id);
    if (kind === "update")
      next.cards = cards.map((c) =>
        c.id === id ? { ...c, text: cmd.text.trim() } : c,
      );
    if (kind === "move")
      next.cards = cards.map((c) =>
        c.id === id ? { ...c, column: cmd.column } : c,
      );
  }
  return next;
}
export function markdown(board: Board) {
  const esc = (s: string) =>
    s
      .replace(
        /[&<>]/g,
        (x) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[x]!,
      )
      .replace(/[\x60*_[\]\\]/g, "\\$&");
  return (
    "# Итоги ретро\n\n" +
    columns
      .map(
        (c) =>
          "## " +
          labels[c] +
          "\n\n" +
          (board.cards
            .filter((x) => x.column === c)
            .map(
              (x) =>
                "- " +
                esc(x.text).replace(/\r?\n/g, "\n  ") +
                " · " +
                esc(x.name),
            )
            .join("\n") || "_Нет карточек_"),
      )
      .join("\n\n") +
    "\n"
  );
}
