<script setup lang="ts">
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  shallowRef,
  watch,
} from "vue";
import {
  cardText,
  columns,
  labels,
  markdown,
  name as validName,
  type Card,
  type Column,
  type Point,
  type Stroke,
} from "./domain.ts";
import { Session, type View } from "./session.ts";
import Icon from "./Icon.vue";
import BoardPreview from "./BoardPreview.vue";

const view = shallowRef<View>();
const session = new Session((v) => (view.value = v));
view.value = session.view;
const name = ref(""),
  busy = ref(false),
  notice = ref(""),
  tools = ref(false),
  marker = ref(false);
const scheme = window.matchMedia("(prefers-color-scheme: dark)");
function storedTheme(): string | null {
  try {
    return localStorage.getItem("retro-room:theme");
  } catch {
    return null;
  }
}
const preferredTheme = ref(storedTheme());
const deviceDark = ref(scheme.matches);
const dark = computed(
  () =>
    preferredTheme.value === "dark" ||
    (preferredTheme.value !== "light" && deviceDark.value),
);
const updateScheme = (event: MediaQueryListEvent) => {
  deviceDark.value = event.matches;
};
watch(
  dark,
  (enabled) => {
    document.documentElement.dataset.theme = enabled ? "dark" : "light";
    queueDraw();
  },
  { immediate: false },
);
document.documentElement.dataset.theme = dark.value ? "dark" : "light";
function toggleTheme() {
  preferredTheme.value = dark.value ? "light" : "dark";
  try {
    localStorage.setItem("retro-room:theme", preferredTheme.value);
  } catch {
    /* Browser storage can be unavailable. */
  }
}
const main = ref<HTMLElement>();
const scrollArea = ref<HTMLDivElement>();
const activeColumn = ref<Column>("good");
function updateColumn() {
  const area = scrollArea.value;
  if (!area) return;
  const center = area.getBoundingClientRect().left + area.clientWidth / 2;
  const visible = columns.find((col) => {
    const rect = document
      .getElementById("column-" + col)
      ?.getBoundingClientRect();
    return !!rect && rect.left <= center && rect.right >= center;
  });
  if (visible) activeColumn.value = visible;
}
function jumpColumn(col: Column) {
  const target = document.getElementById("column-" + col);
  if (!target || !scrollArea.value) return;
  activeColumn.value = col;
  scrollArea.value.scrollTo({
    left: target.offsetLeft,
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "instant"
      : "smooth",
  });
  target.querySelector("h2")?.focus({ preventScroll: true });
}
function skipToMain() {
  main.value?.focus();
}
let editorTrigger: HTMLElement | undefined;
function closeEditor() {
  editor.value = undefined;
  void nextTick(() => {
    if (editorTrigger?.isConnected) editorTrigger.focus();
  });
}
const editor = ref<{ id?: string; column: Column; text: string } | undefined>();
const textarea = ref<HTMLTextAreaElement>(),
  canvas = ref<HTMLCanvasElement>();
const moving = ref<Card>(),
  draft = ref<Point[]>([]);
let drawing = false,
  raf = 0,
  observer: ResizeObserver | undefined;
const board = computed(() => view.value!.board);
const isHost = computed(() => view.value?.mode === "host");
const visible = computed(
  () => isHost.value || !!view.value?.me || session.hadBoard,
);
const canEdit = computed(() => view.value?.editable === true);
const buckets = computed(
  () =>
    Object.fromEntries(
      columns.map((c) => [c, board.value.cards.filter((x) => x.column === c)]),
    ) as Record<Column, Card[]>,
);
const own = (obj: { owner: string }) =>
  isHost.value || obj.owner === view.value?.me?.id;
onMounted(() => {
  scheme.addEventListener("change", updateScheme);
  void session.init();
});
onUnmounted(() => {
  observer?.disconnect();
  scheme.removeEventListener("change", updateScheme);
  cancelAnimationFrame(raf);
});
watch(canvas, (el) => {
  observer?.disconnect();
  if (el) {
    observer = new ResizeObserver(queueDraw);
    observer.observe(el);
    queueDraw();
  }
});
watch(() => board.value.strokes, queueDraw);
watch(canEdit, (active) => {
  if (!active) {
    drawing = false;
    draft.value = [];
    queueDraw();
  }
});
async function enter() {
  if (busy.value || !validName(name.value)) return;
  busy.value = true;
  try {
    await (session.guestRoom
      ? session.join(name.value)
      : session.create(name.value));
  } finally {
    busy.value = false;
  }
}
async function copy() {
  try {
    await navigator.clipboard.writeText(view.value!.invite);
    notice.value = "Приглашение скопировано.";
  } catch {
    notice.value = "Выделите и скопируйте ссылку в поле.";
  }
}
async function open(col: Column, card?: Card) {
  if (editor.value?.text && !window.confirm("Заменить текущий черновик?"))
    return;
  editorTrigger =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : undefined;
  editor.value = { id: card?.id, column: col, text: card?.text ?? "" };
  await nextTick();
  textarea.value?.focus();
}
async function save() {
  if (!editor.value || busy.value || !cardText(editor.value.text)) return;
  const e = editor.value;
  busy.value = true;
  try {
    const ok = await session.command(
      e.id
        ? { kind: "update", id: e.id, text: e.text }
        : {
            kind: "add",
            id: crypto.randomUUID(),
            column: e.column,
            text: e.text,
          },
    );
    if (ok && editor.value === e) {
      notice.value = "";
      closeEditor();
    } else if (!ok) notice.value = "Не сохранено. Черновик остался в форме.";
  } finally {
    busy.value = false;
  }
}
async function move(card: Card, value: Column) {
  if (value !== card.column)
    await session.command({ kind: "move", id: card.id, column: value });
}
function drop(col: Column) {
  if (moving.value && canEdit.value) void move(moving.value, col);
  moving.value = undefined;
}
function queueDraw() {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    const el = canvas.value;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const ratio = Math.min(devicePixelRatio, 2);
    const w = Math.round(rect.width * ratio),
      h = Math.round(rect.height * ratio);
    if (el.width !== w || el.height !== h) {
      el.width = w;
      el.height = h;
    }
    const ctx = el.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = 3 * ratio;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const line = (s: Point[], color: string) => {
      if (!s.length) return;
      ctx.beginPath();
      ctx.strokeStyle = color;
      s.forEach(([x, y], i) => {
        if (i) ctx.lineTo(x * w, y * h);
        else ctx.moveTo(x * w, y * h);
      });
      if (s.length === 1) ctx.lineTo(s[0][0] * w + 0.1, s[0][1] * h);
      ctx.stroke();
    };
    for (const s of board.value.strokes)
      line(s.points, dark.value ? "#b6a8ff" : "#5932ab");
    line(draft.value, dark.value ? "#ffa48f" : "#be4c31");
  });
}
function point(e: PointerEvent): Point {
  const rect = canvas.value!.getBoundingClientRect();
  const f = (x: number) =>
    Math.round(Math.max(0, Math.min(1, x)) * 10000) / 10000;
  return [
    f((e.clientX - rect.left) / rect.width),
    f((e.clientY - rect.top) / rect.height),
  ];
}
function start(e: PointerEvent) {
  if (!canEdit.value || !marker.value || !e.isPrimary || e.button !== 0) return;
  canvas.value?.setPointerCapture(e.pointerId);
  draft.value = [point(e)];
  drawing = true;
  queueDraw();
}
function paint(e: PointerEvent) {
  if (!drawing || !e.isPrimary) return;
  const p = point(e),
    last = draft.value.at(-1);
  if (last && Math.hypot(last[0] - p[0], last[1] - p[1]) < 0.002) return;
  if (draft.value.length >= 500)
    draft.value = draft.value.filter((_, i) => i % 2 === 0);
  draft.value.push(p);
  queueDraw();
}
async function stop(e: PointerEvent) {
  if (!drawing || !e.isPrimary) return;
  if (e.type === "pointercancel") {
    drawing = false;
    draft.value = [];
    queueDraw();
    return;
  }
  paint(e);
  const points = draft.value.slice();
  drawing = false;
  draft.value = [];
  queueDraw();
  if (
    !(await session.command({
      kind: "addStroke",
      id: crypto.randomUUID(),
      points,
    }))
  )
    notice.value = "Штрих не сохранён.";
}
function download() {
  const url = URL.createObjectURL(
    new Blob([markdown(board.value)], { type: "text/markdown;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "retro.md";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function removeStroke(s: Stroke) {
  void session.command({ kind: "removeStroke", id: s.id });
}
function closeRoom() {
  const message = session.localOnly
    ? "Закрыть локальную доску?"
    : "Закрыть комнату для всех?";
  if (window.confirm(message)) void session.closeRoom();
}
function reload() {
  window.location.reload();
}
function clear() {
  if (window.confirm("Удалить локальную историю без восстановления?"))
    void session.clear();
}
</script>

<template>
  <div class="shell" v-if="view">
    <button class="skip-link" @click="skipToMain">К содержимому</button>
    <header class="top">
      <div class="brand">
        <span class="logo"><Icon name="board" :size="22" /></span>
        <span>Retro Room<small>Ретроспективы для команд</small></span>
      </div>
      <div class="header-actions">
        <div class="connection" data-testid="status" role="status">
          <span :class="{ live: view.signal || view.editable }"></span>
          {{ view.status }}
        </div>
        <button
          class="theme-switch"
          type="button"
          aria-label="Тёмная тема"
          :aria-pressed="dark"
          title="Переключить тему"
          @click="toggleTheme"
        >
          <Icon :name="dark ? 'sun' : 'moon'" :size="18" />
        </button>
      </div>
    </header>
    <p class="attention" role="alert" v-if="view.error">{{ view.error }}</p>
    <p class="notice" role="status" v-if="notice">{{ notice }}</p>
    <main v-if="view.mode === 'home'" ref="main" tabindex="-1" class="entry">
      <div class="intro">
        <span class="eyebrow"
          ><Icon name="spark" :size="14" />
          {{ session.guestRoom ? "ПРИГЛАШЕНИЕ" : "КОМАНДНОЕ РЕТРО" }}</span
        >
        <h1>
          {{
            session.guestRoom
              ? "Вас пригласили на ретро"
              : "Ретро, после которого есть план."
          }}
        </h1>
        <p>
          {{
            session.guestRoom
              ? session.localOnly
                ? "Это приглашение требует подключения к серверу сигналинга."
                : "Введите имя. Ведущий подтвердит вашу заявку, после чего откроется общая доска."
              : "Соберите мысли команды на одной доске: что получилось, что мешало и что попробуем дальше."
          }}
        </p>
        <BoardPreview v-if="!session.guestRoom" />
      </div>
      <form class="entrycard" @submit.prevent="enter">
        <span class="entry-glyph"
          ><Icon :name="session.guestRoom ? 'people' : 'board'" :size="24"
        /></span>
        <h2>
          {{
            session.localOnly
              ? "Публичное демо"
              : session.guestRoom
                ? "Вход по приглашению"
                : "Начать ретроспективу"
          }}
        </h2>
        <p class="form-copy" v-if="session.localOnly">
          Доска работает в этом браузере. Гостевой вход недоступен: сервер
          сигналинга пока не подключён.
        </p>
        <p v-else class="form-copy">
          {{
            session.guestRoom
              ? "Так ваше имя увидят остальные участники."
              : "Представьтесь, затем отправьте команде ссылку."
          }}
        </p>
        <template v-if="!session.localOnly || !session.guestRoom">
          <label for="display-name">Ваше имя</label
          ><input
            id="display-name"
            v-model="name"
            maxlength="40"
            autocomplete="nickname"
            placeholder="Например, Сергей"
          />
          <button
            class="primary"
            type="submit"
            :disabled="busy || !validName(name)"
          >
            {{
              session.localOnly
                ? "Открыть локальную доску"
                : session.guestRoom
                  ? "Войти"
                  : "Создать комнату"
            }}
            <Icon name="arrow" :size="18" />
          </button>
        </template>
        <a v-else href="./">Открыть демо без приглашения</a>
        <p class="muted form-foot">
          <Icon name="lock" :size="16" /> Без регистрации и установки
        </p>
      </form>
    </main>
    <main
      v-else-if="view.mode === 'closed'"
      ref="main"
      tabindex="-1"
      class="waiting"
    >
      <span class="entry-glyph"><Icon name="lock" /></span>
      <h1>{{ view.status }}</h1>
      <p v-if="session.guestRoom">
        Можно запросить новый вход, если комната ещё открыта.
      </p>
      <button
        class="primary"
        v-if="session.guestRoom"
        @click="session.join(name || view.me?.name || 'Гость')"
      >
        Запросить вход снова
      </button>
      <button v-else @click="clear">Удалить локальную историю</button>
      <button v-if="!session.guestRoom" @click="reload">На главную</button>
    </main>
    <main v-else-if="!visible" ref="main" tabindex="-1" class="waiting">
      <span class="entry-glyph"><Icon name="clock" /></span>
      <span class="eyebrow">КОМНАТА ОЖИДАНИЯ</span>
      <h1>{{ view.status }}</h1>
      <p>Содержимое доски появится после допуска ведущего.</p>
      <button @click="session.reconnectNow()">Повторить подключение</button>
    </main>
    <main v-else ref="main" tabindex="-1" class="workbench">
      <div class="room-head">
        <div>
          <span class="eyebrow">ОБЩАЯ ДОСКА</span>
          <h1>Ретроспектива</h1>
          <p class="room-meta">
            <span data-testid="revision">Ревизия {{ board.rev }}</span>
            <span v-if="view.ice">{{ view.ice }}</span>
          </p>
        </div>
        <div class="toolbar">
          <button
            :aria-pressed="marker"
            :disabled="!canEdit"
            @click="marker = !marker"
          >
            <Icon name="pen" :size="17" />
            {{ marker ? "Выключить маркер" : "Маркер" }}
          </button>
          <button
            :aria-expanded="tools"
            aria-controls="participant-panel"
            @click="tools = !tools"
          >
            <Icon name="people" :size="17" /> Участники ·
            {{ view.people.length }}
          </button>
          <button v-if="isHost" @click="download">
            <Icon name="download" :size="17" /> Экспорт Markdown
          </button>
          <button
            class="primary"
            v-if="isHost && !session.localOnly"
            @click="copy"
          >
            <Icon name="link" :size="17" /> Копировать приглашение
          </button>
        </div>
      </div>
      <label v-if="isHost && !session.localOnly" class="link"
        ><span>Ссылка для гостей</span
        ><input
          aria-label="Ссылка для гостей"
          readonly
          :value="view.invite"
          @focus="($event.target as HTMLInputElement).select()"
      /></label>
      <div class="attention" v-if="!canEdit">
        Изменения на паузе.
        <button v-if="!isHost" @click="session.reconnectNow()">
          Повторить подключение</button
        ><button v-if="view.storagePaused" @click="session.recoverStorage()">
          Повторить запись
        </button>
      </div>
      <section
        v-if="isHost && view.pending.length"
        class="panel"
        aria-label="Заявки на вход"
      >
        <h2>Заявки на вход</h2>
        <div class="person" v-for="r in view.pending" :key="r.route">
          <span>{{ r.name }}</span><button
            class="primary"
            @click="session.decide(r.route, true)"
          >
            Принять</button
          ><button @click="session.decide(r.route, false)">Отклонить</button>
        </div>
      </section>
      <section
        v-show="tools"
        id="participant-panel"
        class="panel participant-panel"
        aria-label="Участники комнаты"
      >
        <h2>Участники комнаты</h2>
        <div v-for="actor in view.people" :key="actor.id" class="person">
          <span>{{ actor.name }}<small v-if="actor.host">Ведущий</small></span
          ><button
            v-if="isHost && !actor.host"
            :disabled="!canEdit"
            @click="session.remove(actor.id)"
          >
            Удалить из комнаты
          </button>
        </div>
        <button
          v-if="isHost"
          class="danger"
          :disabled="!canEdit"
          @click="closeRoom"
        >
          {{ session.localOnly ? "Закрыть доску" : "Закрыть комнату" }}
        </button>
      </section>
      <form
        v-if="editor"
        @submit.prevent="save"
        @keydown.esc.prevent="closeEditor"
        class="panel edit"
        aria-label="Редактор карточки"
      >
        <label for="draft"
          >{{ editor.id ? "Изменить карточку" : "Новая карточка" }} ·
          {{ labels[editor.column] }}</label
        >
        <textarea
          id="draft"
          ref="textarea"
          v-model="editor.text"
          maxlength="2000"
          rows="3"
          placeholder="Что хотите обсудить?"
        ></textarea>
        <div class="editor-actions">
          <span class="muted character-count"
            >{{ editor.text.length }} / 2000</span
          >
          <button
            class="primary"
            :disabled="!canEdit || busy || !cardText(editor.text)"
          >
            Сохранить карточку
          </button>
          <button type="button" @click="closeEditor">Отмена</button>
        </div>
      </form>
      <nav class="mobile-nav" aria-label="Перейти к колонке">
        <button
          v-for="col in columns"
          :key="col"
          type="button"
          :class="col"
          :aria-current="activeColumn === col ? 'true' : undefined"
          @click="jumpColumn(col)"
        >
          <span class="color-dot"></span>{{ labels[col] }}
        </button>
      </nav>
      <div class="scroll-area" ref="scrollArea" @scroll.passive="updateColumn">
        <div class="board">
          <section
            v-for="col in columns"
            :key="col"
            :id="'column-' + col"
            :class="'column ' + col"
            @dragover.prevent
            @drop.prevent="drop(col)"
            :aria-label="labels[col]"
          >
            <div class="column-title">
              <h2 tabindex="-1">
                <span class="color-dot"></span>{{ labels[col] }}
              </h2>
              <span>{{ buckets[col].length }}</span>
            </div>
            <button
              class="add"
              :disabled="!canEdit"
              @click="open(col)"
              :aria-label="'Добавить карточку: ' + labels[col]"
            >
              <Icon name="plus" :size="17" /> Добавить карточку
            </button>
            <p v-if="!buckets[col].length" class="empty">
              <Icon name="note" :size="21" /> Пока пусто. Добавьте первую
              карточку.
            </p>
            <article
              class="card"
              v-for="card in buckets[col]"
              :key="card.id"
              :data-testid="'card-' + card.id"
              :draggable="canEdit && own(card) && !marker"
              @dragstart="
                moving = card;
                $event.dataTransfer?.setData('text/plain', card.id);
              "
              @dragend="moving = undefined"
            >
              <p>{{ card.text }}</p>
              <small class="card-author"
                ><span aria-hidden="true">{{
                  [...card.name][0]?.toUpperCase()
                }}</span
                >{{ card.name }}</small
              >
              <div class="card-actions" v-if="own(card)">
                <button :disabled="!canEdit" @click="open(col, card)">
                  Изменить
                </button>
                <label class="sr-only" :for="'move-' + card.id"
                  >Переместить карточку</label
                >
                <select
                  :id="'move-' + card.id"
                  :disabled="!canEdit"
                  :value="col"
                  @change="
                    move(
                      card,
                      ($event.target as HTMLSelectElement).value as Column,
                    )
                  "
                >
                  <option v-for="c in columns" :key="c" :value="c">
                    {{ labels[c] }}
                  </option>
                </select>
                <button
                  class="danger"
                  :disabled="!canEdit"
                  @click="session.command({ kind: 'remove', id: card.id })"
                >
                  Удалить
                </button>
              </div>
            </article>
          </section>
          <canvas
            ref="canvas"
            aria-label="Полотно для рисования"
            data-testid="canvas"
            :class="{ drawing: marker && canEdit }"
            @pointerdown="start"
            @pointermove="paint"
            @pointerup="stop"
            @pointercancel="stop"
          ></canvas>
        </div>
      </div>
      <details class="panel strokes" v-if="board.strokes.length">
        <summary>
          Штрихи
          <span data-testid="stroke-count">{{ board.strokes.length }}</span>
        </summary>
        <div
          class="person"
          v-for="(stroke, i) in board.strokes"
          :key="stroke.id"
        >
          <span>Штрих {{ i + 1 }} · {{ stroke.name }}</span
          ><button
            v-if="own(stroke)"
            :disabled="!canEdit"
            @click="removeStroke(stroke)"
          >
            Удалить штрих
          </button>
        </div>
      </details>
    </main>
    <footer>
      <strong>Retro Room</strong
      ><span><Icon name="lock" :size="14" /> Доска хранится у ведущего</span>
    </footer>
  </div>
</template>
