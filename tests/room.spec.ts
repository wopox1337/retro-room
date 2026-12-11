import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { readFile } from "node:fs/promises";
const by = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
async function open(browser: Browser, contexts: BrowserContext[], url: string) {
  const context = await browser.newContext({ acceptDownloads: true });
  contexts.push(context);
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
) {
  const p = await open(
    browser,
    contexts,
    await h.getByLabel("Ссылка для гостей").inputValue(),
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
  await by(row as unknown as Page, "Принять").click();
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
    await a.getByText(/^Штрихи /).click();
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
    await Promise.all(contexts.map((c) => c.close()));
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
    const guests = await Promise.all(
      names.map((who) => guest(browser, contexts, h, who)),
    );
    for (let i = 0; i < 11; i++) await approve(h, guests[i], names[i]);
    await Promise.all(
      guests.map((p, i) =>
        write(p, "Что попробуем", "Идея " + String(i + 1).padStart(2, "0")),
      ),
    );
    await draw(guests[0]);
    for (const p of [h, ...guests]) {
      await expect(p.getByTestId("revision")).toHaveText("Ревизия 12");
      await expect(p.getByRole("article")).toHaveCount(11);
    }
  } finally {
    await Promise.all(contexts.map((c) => c.close()));
  }
});
