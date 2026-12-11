import { expect, test, type Page } from "@playwright/test";
import { createHmac } from "node:crypto";
import { performance } from "node:perf_hooks";

const roomSize = Number(process.env.RETRO_STRESS_PEOPLE || "12");
const rounds = 8;
const by = (p: Page, name: string) => p.getByRole("button", { name, exact: true });
const revision = (p: Page, rev: number) =>
  expect(p.getByTestId("revision")).toHaveText("Ревизия " + rev);

test("active room: concurrent edits and complete replication", async ({ browser }) => {
  test.setTimeout(240_000);
  const started = performance.now();
  const ip = process.env.RETRO_TEST_TURN_IP;
  const secret = process.env.RETRO_TEST_TURN_SECRET;
  if (!ip || !secret) throw Error("missing the local coturn fixture");
  async function relayPage() {
    const page = await browser.newPage();
    await page.route("**/turn-test", async (route) => {
      const username = Math.floor(Date.now() / 1000) + 600 + ":retro-capacity";
      const credential = createHmac("sha1", secret!).update(username).digest("base64");
      return route.fulfill({ json: { iceServers: [{ urls: "turn:" + ip + ":3479?transport=udp", username, credential }] } });
    });
    return page;
  }
  const host = await relayPage();
  const pages = [host];
  const errors: string[] = [];
  host.on("pageerror", (e) => errors.push(e.message));
  try {
    await host.goto("/");
    await host.getByLabel("Ваше имя").fill("Ведущий");
    await by(host, "Создать комнату").click();
    await expect(host.getByTestId("status")).toContainText("Комната открыта");
    const invite = await host.getByLabel("Ссылка для гостей").inputValue();
    const join = async (name: string) => {
      const guest = await relayPage();
      pages.push(guest);
      guest.on("pageerror", (e) => errors.push(e.message));
      await guest.goto(invite);
      await guest.getByLabel("Ваше имя").fill(name);
      await by(guest, "Войти").click();
      return guest;
    };
    const prepare = async (page: Page, message: string) => {
      await by(page, "Добавить карточку: Что попробуем").click();
      await page.getByLabel(/Новая карточка/).fill(message);
    };
    const body = "тестовая карточка ".repeat(24).trim();
    for (let i = 0; i < 10; i++) {
      await prepare(host, "Исходная " + i + " " + body);
      await by(host, "Сохранить карточку").click();
      await revision(host, i + 1);
    }
    const guests: Page[] = [];
    const approvals: number[] = [];
    // Several guests arrive together; approve one at a time as a facilitator would.
    for (let i = 1; i < roomSize; i += 4) {
      const names = Array.from({ length: Math.min(4, roomSize - i) },
        (_, j) => "Участник " + String(i + j).padStart(2, "0"));
      const group = await Promise.all(names.map(join));
      for (const [j, guest] of group.entries()) {
        const row = host.getByRole("region", { name: "Заявки на вход" })
          .locator(".person").filter({ hasText: names[j] });
        const admit = performance.now();
        await row.getByRole("button", { name: "Принять", exact: true }).click();
        await expect(guest.getByTestId("status")).toContainText("Подключено по WebRTC");
        await expect(guest.getByRole("article")).toHaveCount(10);
        await expect(guest.getByText("TURN relay", { exact: false })).toBeVisible();
        approvals.push(Math.round(performance.now() - admit));
        guests.push(guest);
      }
    }
    const active = [host, ...guests];
    const rejections: number[] = [];
    if (roomSize === 12) {
      const extra = await join("Сверх лимита");
      await expect(extra.getByRole("heading", { name: "Ведущий отклонил вход." })).toBeVisible();
      await expect(extra.getByRole("article")).toHaveCount(0);
      rejections.push(13);
    }
    const burst: number[] = [];
    const unique: string[] = [];
    for (let round = 0; round < rounds; round++) {
      const messages = active.map((_, i) => "Раунд " + round + ":" + i + " | " + body);
      unique.push(...messages);
      await Promise.all(active.map((page, i) => prepare(page, messages[i])));
      const send = performance.now();
      await Promise.all(active.map((page) => page.evaluate(() => {
        const button = Array.from(document.querySelectorAll("button")).find(
          (el) => el.textContent?.trim() === "Сохранить карточку");
        if (!button || button.disabled) throw Error("Save unavailable");
        button.click();
      })));
      await Promise.all(active.map((page) => revision(page, 10 + (round + 1) * roomSize)));
      burst.push(Math.round(performance.now() - send));
    }
    const expected = [...Array.from({ length: 10 }, (_, i) => "Исходная " + i + " " + body), ...unique].sort();
    await Promise.all(active.map(async (page) => {
      await expect(page.getByRole("article")).toHaveCount(expected.length);
      const texts = await page.getByRole("article").locator("p").allTextContents();
      expect(texts.sort()).toEqual(expected);
    }));
    expect(errors).toEqual([]);
    console.info("RETRO_STRESS " + JSON.stringify({
      people: roomSize, rounds, commands: unique.length, totalCards: expected.length,
      finalRevision: 10 + unique.length, approvalsMs: approvals, burstMs: burst,
      rejectedAt: rejections, elapsedSeconds: Math.round((performance.now() - started) / 1000)
    }));
  } finally {
    await Promise.allSettled(pages.map((page) => page.close()));
  }
});
