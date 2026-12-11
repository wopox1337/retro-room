import { createHmac } from "node:crypto";
import { expect, test } from "@playwright/test";

const ip = process.env.RETRO_TEST_TURN_IP;
const key = process.env.RETRO_TEST_TURN_SECRET;

test("A6 local: relay-only ICE actually selects TURN and delivers a board update", async ({
  browser,
}) => {
  test.skip(!ip || !key, "Requires an isolated coturn fixture");
  const [host, guest] = [
    await browser.newContext(),
    await browser.newContext(),
  ];
  try {
    for (const context of [host, guest]) {
      await context.route("**/turn-test", async (route) => {
        const username = Math.floor(Date.now() / 1000) + 180 + ":retro-ci";
        const credential = createHmac("sha1", key!)
          .update(username)
          .digest("base64");
        await route.fulfill({
          json: {
            iceServers: [
              {
                urls: "turn:" + ip + ":3479?transport=udp",
                username,
                credential,
              },
            ],
          },
          headers: { "cache-control": "no-store" },
        });
      });
    }
    const h = await host.newPage();
    const g = await guest.newPage();
    await h.goto("/");
    await h.getByLabel("Ваше имя").fill("Ведущий");
    await h.getByRole("button", { name: "Создать комнату" }).click();
    await expect(h.getByTestId("status")).toContainText("Комната открыта");
    await g.goto(await h.getByLabel("Ссылка для гостей").inputValue());
    await g.getByLabel("Ваше имя").fill("Гость TURN");
    await g.getByRole("button", { name: "Войти", exact: true }).click();
    await h.getByRole("button", { name: "Принять", exact: true }).click();
    await expect(g.getByTestId("status")).toContainText("Подключено по WebRTC");
    await expect(g.getByText("TURN relay", { exact: false })).toBeVisible();
    await g
      .getByRole("button", { name: "Добавить карточку: Что получилось" })
      .click();
    await g.getByLabel(/Новая карточка/).fill("Передано через TURN");
    await g.getByRole("button", { name: "Сохранить карточку" }).click();
    await expect(
      h.getByText("Передано через TURN", { exact: true }),
    ).toBeVisible();
  } finally {
    await Promise.allSettled([host.close(), guest.close()]);
  }
});
