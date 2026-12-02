import { expect, test } from "@playwright/test";

test("landing page renders with tokens, loaded DM Sans, and no overflow", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(page).toHaveTitle("StitchTrack | Every detail, beautifully together");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Every detail,\s*beautifully together\./);
  await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
  await expect(page.getByText("order management is not available yet", { exact: false })).toBeVisible();
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(255, 252, 252)");
  await page.evaluate(() => document.fonts.ready);
  const font = await page.evaluate(() => ({
    family: getComputedStyle(document.body).fontFamily,
    loaded: [...document.fonts].some((face) => /DM[ _]Sans/.test(face.family) && face.status === "loaded"),
  }));
  expect(font.family).toMatch(/DM[ _]Sans/);
  expect(font.loaded).toBe(true);

  await page.screenshot({ path: testInfo.outputPath("landing.png"), fullPage: true });

  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() =>
      document.documentElement.scrollWidth <= window.innerWidth
    ), "no horizontal overflow at " + width + "px").toBe(true);
  }
  expect(errors).toEqual([]);
});

test("keyboard skip link and section navigation work", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await expect(skip).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await page.getByRole("navigation").getByRole("link", { name: "Our vision" }).click();
  await expect(page).toHaveURL(/#vision$/);
  await expect(page.getByRole("heading", { name: "More space for what you do best." })).toBeInViewport();
  await page.getByRole("navigation").getByRole("link", { name: "About", exact: true }).click();
  await expect(page).toHaveURL(/#about$/);
  await expect(page.getByRole("heading", { name: /Care for the craft\.\s*Clarity for the business\./ })).toBeInViewport();
  await page.getByRole("link", { name: "Back to top" }).click();
  await expect(page).toHaveURL(/#top$/);
  await expect(page.getByRole("navigation")).toBeInViewport();
});
