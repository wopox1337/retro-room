import { expect, test } from "@playwright/test";

test("modern entry and board are keyboard operable at 390 px", async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
    colorScheme: "light",
  });
  try {
    const page = await context.newPage();
    await page.goto("http://127.0.0.1:5173/");
    const noPageOverflow = () =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    expect(await noPageOverflow()).toBe(true);
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("button", { name: "К содержимому", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("main")).toBeFocused();
    const theme = page.getByRole("button", {
      name: "Тёмная тема",
      exact: true,
    });
    await theme.focus();
    await page.keyboard.press("Enter");
    await expect(theme).toHaveAttribute("aria-pressed", "true");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.getByLabel("Ваше имя").fill("Саша");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("status")).toHaveText("Комната открыта");
    expect(await noPageOverflow()).toBe(true);

    const jump = page
      .getByRole("navigation", { name: "Перейти к колонке" })
      .getByRole("button", { name: "Что попробуем", exact: true });
    await jump.focus();
    await page.keyboard.press("Enter");
    const lane = page.getByRole("region", {
      name: "Что попробуем",
      exact: true,
    });
    await expect(lane.getByRole("heading")).toBeFocused();
    await expect
      .poll(() => page.locator(".scroll-area").evaluate((el) => el.scrollLeft))
      .toBeGreaterThan(200);
    const add = lane.getByRole("button", {
      name: "Добавить карточку: Что попробуем",
    });
    await add.focus();
    await page.keyboard.press("Enter");
    const form = page.getByRole("form", { name: "Редактор карточки" });
    await expect(form.getByRole("textbox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(form).toHaveCount(0);
    await expect(add).toBeFocused();

    await page.keyboard.press("Enter");
    await form.getByRole("textbox").fill("Добавить короткое демо");
    await form.getByRole("button", { name: "Сохранить карточку" }).focus();
    await page.keyboard.press("Enter");
    await expect(
      lane.getByText("Добавить короткое демо", { exact: true }),
    ).toBeVisible();
    expect(await noPageOverflow()).toBe(true);
  } finally {
    await context.close();
  }
});
