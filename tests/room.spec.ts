import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
  type Locator,
} from "@playwright/test";
import { readFile } from "node:fs/promises";
const by = (p: Page | Locator, name: string) =>
  p.getByRole("button", { name, exact: true });
async function open(
  browser: Browser,
  contexts: BrowserContext[],
  url: string,
  testChannel = false,
) {
  const context = await browser.newContext({ acceptDownloads: true });
  contexts.push(context);
  if (testChannel)
    await context.addInitScript(() => {
      const sent = RTCDataChannel.prototype.send;
      RTCDataChannel.prototype.send = function (
        this: RTCDataChannel,
        data: string | Blob | ArrayBuffer | ArrayBufferView,
      ) {
        if (typeof data === "string" && data.includes('"t":"hello"')) {
          (window as Window & { testChannel?: RTCDataChannel }).testChannel =
            this;
          this.addEventListener(
            "close",
            () => {
              document.documentElement.dataset.testChannelClosed = "true";
            },
            { once: true },
          );
        }
        Reflect.apply(sent, this, [data]);
      };
    });
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
async function host(browser: Browser, contexts: BrowserContext[]) {
  const p = await open(browser, contexts, "/");
  await p.getByLabel("Ваше имя").fill("Ведущая");
  await by(p, "Создать комнату").click();
  await expect(p.getByTestId("status")).toContainText("Комната открыта");
  return p;
}
async function guest(
  browser: Browser,
  contexts: BrowserContext[],
  h: Page,
  who: string,
  testChannel = false,
) {
  const p = await open(
    browser,
    contexts,
    await h.getByLabel("Ссылка для гостей").inputValue(),
    testChannel,
  );
  await p.getByLabel("Ваше имя").fill(who);
  await by(p, "Войти").click();
  await expect(p.getByRole("main")).toContainText("Ожидание одобрения");
  return p;
}
async function approve(h: Page, g: Page, who: string) {
  const row = h
    .getByRole("region", { name: "Заявки на вход" })
    .locator(".person")
    .filter({ hasText: who });
  await by(row, "Принять").click();
  await expect(g.getByTestId("status")).toContainText("Подключено по WebRTC");
}
async function write(p: Page, col: string, value: string) {
  await by(p, "Добавить карточку: " + col).click();
  await p.getByLabel(/Новая карточка/).fill(value);
  await by(p, "Сохранить карточку").click();
  await expect(p.getByText(value, { exact: true })).toBeVisible();
}
async function draw(p: Page) {
  await by(p, "Маркер").click();
  const box = await p.getByTestId("canvas").boundingBox();
  if (!box) throw Error("canvas absent");
  await p.mouse.move(box.x + 40, box.y + 210);
  await p.mouse.down();
  await p.mouse.move(box.x + 150, box.y + 270, { steps: 7 });
  await p.mouse.up();
  await by(p, "Выключить маркер").click();
  await expect(p.getByTestId("stroke-count")).toHaveText("1");
}
test("A1–A5: guest approval, concurrent edits, strokes, late snapshot, recovery and moderation", async ({
  browser,
}) => {
  const contexts: BrowserContext[] = [];
  try {
    const h = await host(browser, contexts);
    const a = await guest(browser, contexts, h, "Аня");
    await approve(h, a, "Аня");
    await write(a, "Что получилось", "Согласовали критерии");
    await draw(a);
    const b = await guest(browser, contexts, h, "Борис");
    await expect(
      b.getByText("Согласовали критерии", { exact: true }),
    ).toHaveCount(0);
    await approve(h, b, "Борис");
    await expect(
      b.getByText("Согласовали критерии", { exact: true }),
    ).toBeVisible();
    await expect(b.getByTestId("stroke-count")).toHaveText("1");
    await expect(
      b
        .getByRole("article")
        .filter({ hasText: "Согласовали критерии" })
        .getByRole("button"),
    ).toHaveCount(0);
    await Promise.all([
      write(a, "Что мешало", "Долгий созвон"),
      write(b, "Что попробуем", "Короткие созвоны"),
    ]);
    await a
      .getByRole("article")
      .filter({ hasText: "Согласовали критерии" })
      .getByLabel("Переместить карточку")
      .selectOption("try");
    await expect(
      b.getByRole("region", { name: "Что попробуем" }),
    ).toContainText("Согласовали критерии");
    await a
      .getByRole("article")
      .filter({ hasText: "Долгий созвон" })
      .getByRole("button", { name: "Удалить", exact: true })
      .click();
    await a.locator("details.strokes > summary").click();
    await by(a, "Удалить штрих").click();
    for (const p of [h, a, b]) {
      await expect(p.getByTestId("revision")).toHaveText("Ревизия 7");
      await expect(p.getByText("Долгий созвон", { exact: true })).toHaveCount(
        0,
      );
      await expect(p.getByTestId("stroke-count")).toHaveCount(0);
    }
    const download = h.waitForEvent("download");
    await by(h, "Экспорт Markdown").click();
    const exported = await (await download).path();
    const md = await readFile(exported!, "utf8");
    expect(md).toContain(
      "## Что попробуем\n\n- Короткие созвоны · Борис\n- Согласовали критерии · Аня".split(
        "\n",
      )[0],
    );
    expect(md).toContain("Согласовали критерии · Аня");
    expect(md).toContain("Короткие созвоны · Борис");
    expect(md).not.toContain("Долгий созвон");
    await a
      .getByRole("button", { name: "Добавить карточку: Что мешало" })
      .click();
    await a.getByLabel(/Новая карточка/).fill("Черновик пережил паузу");
    await h.goto("about:blank");
    await expect(
      a.getByText("Изменения на паузе.", { exact: false }),
    ).toBeVisible();
    await expect(a.getByLabel(/Новая карточка/)).toHaveValue(
      "Черновик пережил паузу",
    );
    await h.goto("http://127.0.0.1:5173/");
    await expect(h.getByTestId("status")).toContainText("Комната открыта");
    await expect(a.getByTestId("status")).toContainText("Подключено по WebRTC");
    await expect(b.getByTestId("status")).toContainText("Подключено по WebRTC");
    await by(a, "Сохранить карточку").click();
    await expect(
      h.getByText("Черновик пережил паузу", { exact: true }),
    ).toBeVisible();
    await h.getByRole("button", { name: /^Участники · 3$/ }).click();
    await h
      .getByRole("region", { name: "Участники комнаты" })
      .locator(".person")
      .filter({ hasText: "Аня" })
      .getByRole("button", { name: "Удалить из комнаты" })
      .click();
    await expect(
      a.getByRole("heading", { name: "Ведущий удалил вас из комнаты." }),
    ).toBeVisible();
    await write(b, "Что получилось", "Второй гость продолжает");
    await expect(
      h.getByText("Второй гость продолжает", { exact: true }),
    ).toBeVisible();
    await expect(
      h.getByText("Согласовали критерии", { exact: true }),
    ).toBeVisible();
    const oldLink = await h.getByLabel("Ссылка для гостей").inputValue();
    h.once("dialog", (dialog) => void dialog.accept());
    await by(h, "Закрыть комнату").click();
    await expect(
      b.getByRole("heading", { name: "Комната закрыта." }),
    ).toBeVisible();
    const later = await open(browser, contexts, oldLink);
    await later.getByLabel("Ваше имя").fill("Опоздавший");
    await by(later, "Войти").click();
    await expect(
      later.getByRole("heading", { name: "Комната закрыта." }),
    ).toBeVisible();
  } finally {
    await Promise.allSettled(contexts.map((c) => c.close()));
  }
});
test("A5: host rejects invalid and unauthorized DataChannel commands; rate isolation", async ({
  browser,
}) => {
  const contexts: BrowserContext[] = [];
  try {
    const h = await host(browser, contexts);
    const a = await guest(browser, contexts, h, "Автор", true);
    const b = await guest(browser, contexts, h, "Сосед");
    await approve(h, a, "Автор");
    await approve(h, b, "Сосед");
    await write(b, "Что получилось", "Чужая карточка");
    const testId = await a
      .getByRole("article")
      .filter({ hasText: "Чужая карточка" })
      .getAttribute("data-testid");
    if (!testId) throw Error("missing card identity");
    await a.evaluate((id) => {
      const dc = (window as Window & { testChannel?: RTCDataChannel })
        .testChannel;
      if (!dc) throw Error("not a real data channel");
      dc.send(
        JSON.stringify({
          v: 1,
          t: "command",
          commandId: crypto.randomUUID(),
          actor: { host: true },
          command: { kind: "remove", id },
        }),
      );
    }, testId.slice(5));
    await expect(a.getByRole("alert")).toContainText(
      "Можно менять только свои объекты.",
    );
    await expect(h.getByText("Чужая карточка", { exact: true })).toBeVisible();
    await a.evaluate(() => {
      const dc = (window as Window & { testChannel?: RTCDataChannel })
        .testChannel!;
      dc.send(
        JSON.stringify({
          v: 1,
          t: "command",
          commandId: crypto.randomUUID(),
          command: {
            kind: "move",
            id: crypto.randomUUID(),
            column: "not-a-column",
          },
        }),
      );
    });
    await expect(a.getByRole("alert")).toContainText("Некорректная команда.");
    await a.evaluate(() => {
      const dc = (window as Window & { testChannel?: RTCDataChannel })
        .testChannel!;
      for (let i = 0; i < 32; i++) dc.send(JSON.stringify({ v: 1, t: "ping" }));
    });
    await expect(a.locator("html")).toHaveAttribute(
      "data-test-channel-closed",
      "true",
    );
    await write(b, "Что попробуем", "Связь второго гостя жива");
    await expect(h.getByTestId("revision")).toHaveText("Ревизия 2");
  } finally {
    await Promise.allSettled(contexts.map((context) => context.close()));
  }
});
test("A7: one host and eleven simultaneous real WebRTC sessions", async ({
  browser,
}) => {
  const contexts: BrowserContext[] = [];
  test.setTimeout(90000);
  try {
    const h = await host(browser, contexts);
    const names = Array.from(
      { length: 11 },
      (_, i) => "Гость " + String(i + 1).padStart(2, "0"),
    );
    const first = await guest(browser, contexts, h, names[0]);
    await approve(h, first, names[0]);
    await write(first, "Что получилось", "Начальная карточка");
    await draw(first);
    const guests = [
      first,
      ...(await Promise.all(
        names.slice(1).map((who) => guest(browser, contexts, h, who)),
      )),
    ];
    for (let i = 1; i < 11; i++) {
      await approve(h, guests[i], names[i]);
      await expect(
        guests[i].getByText("Начальная карточка", { exact: true }),
      ).toBeVisible();
      await expect(guests[i].getByTestId("stroke-count")).toHaveText("1");
    }
    await Promise.all(
      guests.map((p, i) =>
        write(p, "Что попробуем", "Идея " + String(i + 1).padStart(2, "0")),
      ),
    );
    for (const p of [h, ...guests]) {
      await expect(p.getByTestId("revision")).toHaveText("Ревизия 13");
      await expect(p.getByRole("article")).toHaveCount(12);
    }
  } finally {
    await Promise.allSettled(contexts.map((c) => c.close()));
  }
});
