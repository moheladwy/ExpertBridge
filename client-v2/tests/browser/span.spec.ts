import { test, expect } from "@playwright/test";
import { createRequire } from "node:module";
const axePath = createRequire(process.cwd() + "/package.json").resolve(
  "axe-core/axe.min.js",
);
for (const mode of ["light", "dark"] as const) {
  test(`${mode} foundations, interactive specimens and responsive shell`, async ({
    page,
  }, info) => {
    const problems: string[] = [];
    const loaded = new Set<string>();
    page.on("pageerror", (err) => problems.push(err.message));
    page.on("response", (r) => {
      if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`);
      if (r.url().includes("/span/") && r.url().endsWith(".svg"))
        loaded.add(r.url());
    });
    await page.emulateMedia({
      colorScheme: mode === "dark" ? "light" : "dark",
    });
    await page.goto("/", { waitUntil: "networkidle" });
    await page.getByLabel("Theme").selectOption(mode);
    for (const path of ["/", "/components", "/navigation"]) {
      const [boot] = await Promise.all([
        page.waitForResponse((response) =>
          response.url().endsWith("/span/theme-boot.js"),
        ),
        page.goto(path, { waitUntil: "networkidle" }),
      ]);
      // A full reload may revalidate the cached static bootstrap.
      expect([200, 304]).toContain(boot.status());
      await page.evaluate(() => document.fonts.ready);
      expect(
        await page
          .locator("html")
          .evaluate((e) => e.classList.contains("dark")),
      ).toBe(mode === "dark");
      if (path === "/") {
        expect(loaded.size).toBe(58);
        expect(
          await page
            .locator("img")
            .evaluateAll((nodes) =>
              nodes.every(
                (el) =>
                  el instanceof HTMLImageElement &&
                  el.naturalWidth === el.width &&
                  el.height === 36,
              ),
            ),
        ).toBe(true);
        expect(
          await page.evaluate(
            () =>
              new Set(
                Array.from(document.fonts)
                  .filter((f) => f.status === "loaded")
                  .map((f) => f.family),
              ).size,
          ),
        ).toBeGreaterThanOrEqual(4);
      }
      if (path === "/components")
        await expect(page.locator(".specimen")).toHaveCount(154);
      for (const width of [1280, 1024, 1023, 800, 799, 768, 767, 375, 320]) {
        await page.setViewportSize({ width, height: 920 });
        if (path === "/components" && width === 1280) {
          for (const section of [
            "Field",
            "Dropdown",
            "Tabs",
            "Card",
            "List",
            "Table",
            "Media",
            "Notification",
            "Dialog",
            "Toast",
          ]) {
            await page
              .locator(
                "#" +
                  section +
                  "-" +
                  (mode === "dark" ? "Dark" : "Light") +
                  "-Default",
              )
              .screenshot({
                path: info.outputPath(section + "-" + mode + ".png"),
              });
          }
          await page.evaluate(() => window.scrollTo(0, 0));
        }
        const issues = await page.evaluate(() => {
          const broken = Array.from(
            document.querySelectorAll<HTMLElement>(
              ".specimen,.marks figure,.sandbox,.span-nav-body,.icons li",
            ),
          )
            .filter((e) => e.scrollWidth > e.clientWidth + 1)
            .map((e) => e.id || e.className);
          if (document.documentElement.scrollWidth > innerWidth)
            broken.push("document");
          return broken;
        });
        expect.soft(issues, `${path} ${width}px overflow`).toEqual([]);
        if (path === "/navigation") {
          await expect(page.locator(".span-nav-full")).toBeVisible({
            visible: width >= 1024,
          });
          await expect(page.locator(".span-nav-rail")).toBeVisible({
            visible: width >= 768 && width < 1024,
          });
          await expect(page.locator(".span-nav-toggle")).toBeVisible({
            visible: width < 1024,
          });
        }
        if ([375, 768, 1280].includes(width))
          await page.screenshot({
            path: info.outputPath(
              `${path.slice(1) || "identity"}-${mode}-${width}.png`,
            ),
          });
      }
      await page.addScriptTag({ path: axePath });
      for (const auditWidth of [375, 768, 1280]) {
        await page.setViewportSize({ width: auditWidth, height: 920 });
        const results = await page.evaluate(async () => {
          const axe = (window as unknown as { axe: typeof import("axe-core") })
            .axe;
          const result = await axe.run(document, {
            runOnly: {
              type: "tag",
              values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
            },
          });
          return result.violations.map((r) => [
            r.id,
            r.impact,
            r.nodes[0]?.target,
            r.nodes[0]?.failureSummary,
          ]);
        });
        expect.soft(results, `axe ${path} ${auditWidth}`).toEqual([]);
      }
    }
    expect(problems).toEqual([]);
  });
}
test("keyboard interaction and focus recovery", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/navigation", { waitUntil: "networkidle" });
  await page.keyboard.press("Tab");
  await expect(page.locator(".span-nav-skip")).toBeFocused();
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  await menu.focus();
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "Close menu" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await page.goto("/components", { waitUntil: "networkidle" });
  const box = page.locator(".sandbox");
  const sort = box.getByRole("combobox");
  await sort.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect(sort).toContainText("Oldest first");
  const tabs = box.getByRole("tab");
  await tabs.first().focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(box.getByRole("tabpanel")).toHaveText("People selected");
  const del = box.getByRole("button", { name: "Delete post", exact: true });
  await del.click();
  await expect(
    page.getByRole("dialog").getByRole("button", { name: "Cancel" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(del).toBeFocused();
  const field = box.getByLabel("Email address", { exact: false });
  await field.fill("invalid");
  await box.getByText("Save changes").click();
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await field.fill("noor@example.com");
  await box.getByText("Save changes").click();
  await expect(box.locator(".span-ctl-toast [role=status]")).toContainText(
    "Changes saved",
  );
});
test("all 154 specimens retain the Figma artboard dimensions at reference width", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 920 });
  await page.goto("/components", { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  const heights: Record<string, number> = {
    Button: 48,
    Field: 84,
    Dropdown: 152,
    Navigation: 56,
    Tabs: 56,
    Card: 120,
    List: 80,
    Table: 116,
    Media: 140,
    Notification: 92,
    Dialog: 172,
    Toast: 72,
  };
  const sizes = await page.locator(".sample").evaluateAll((els) =>
    els.map((e) => ({
      fixture: e.parentElement!.id,
      w: e.clientWidth,
      h: e.clientHeight,
    })),
  );
  expect(sizes).toHaveLength(154);
  for (const { fixture, w, h } of sizes) {
    expect.soft([w, h], fixture).toEqual([320, heights[fixture.split("-")[0]]]);
  }
});
test("touch navigation, mixed-direction content, enlarged type and modal boundaries", async ({
  browser,
}) => {
  const page = await browser.newPage({
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    reducedMotion: "reduce",
  });
  await page.goto("http://127.0.0.1:3413/navigation", {
    waitUntil: "networkidle",
  });
  const opener = page.getByRole("button", { name: "Menu", exact: true });
  await opener.tap();
  const menu = page.getByRole("dialog");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Shift+Tab");
  await expect(menu.getByText("Components")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(menu.getByRole("button")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  await expect(page.locator("[lang=ar]")).toHaveCSS("direction", "rtl");
  await page.addStyleTag({ content: "html {font-size:200%}" });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
  await page.close();
});
test("accessibility tree exposes the selected value once, associated errors and dialog context", async ({
  page,
}) => {
  await page.goto("/components", { waitUntil: "networkidle" });
  const panel = page.locator(".sandbox");
  const cdp = await page.context().newCDPSession(page);
  const selected = async () => {
    const { nodes } = await cdp.send("Accessibility.getFullAXTree");
    return nodes.find(
      (n) => n.role?.value === "combobox" && n.name?.value === "Sort by date",
    )?.value?.value;
  };
  expect(await selected()).toBe("Newest first");
  const sort = panel.getByRole("combobox");
  await sort.press("Enter");
  await sort.press("End");
  await sort.press("Enter");
  expect(await selected()).toBe("Oldest first");
  const input = panel.getByRole("textbox", { name: "Email address" });
  await input.fill("bad");
  await panel.getByRole("button", { name: "Save changes" }).click();
  await expect(input).toHaveAccessibleDescription(
    "Enter a valid email address.",
  );
  await panel.getByRole("button", { name: "Delete post", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "Delete this post?" });
  await expect(modal).toHaveAccessibleDescription(
    "It will leave the community feed.",
  );
  await page.keyboard.press("Shift+Tab");
  await expect(
    modal.getByRole("button", { name: "Delete post" }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(modal.getByRole("button", { name: "Cancel" })).toBeFocused();
});
test("live Span spacing survives the browser layout", async ({ page }) => {
  await page.goto("/components", { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  for (const theme of ["Light", "Dark"]) {
    const specimen = (name: string, state = "Default") =>
      page.locator(`#${name}-${theme}-${state} .sample`);
    for (const [family, part, x, y] of [
      ["Card", ".span-rec-heading", 16, 41],
      ["Card", ".span-rec-meta", 16, 82],
      ["Dialog", ".span-ctl-dialog-confirm", 146, 106],
      ["Notification", ".span-rec-avatar", 16, 18],
      ["Table", "thead th:first-child", 16, 4],
      ["Media", "figcaption", 16, 102],
    ] as const) {
      const offset = await specimen(family)
        .locator(part)
        .evaluate((el) => {
          const parent = el.closest(".sample")!.getBoundingClientRect();
          const box = el.getBoundingClientRect();
          return [
            Math.round(box.left - parent.left),
            Math.round(box.top - parent.top),
          ];
        });
      expect
        .soft(Math.abs(offset[0] - x), `${family} ${theme} ${part} x`)
        .toBeLessThanOrEqual(2);
      expect
        .soft(Math.abs(offset[1] - y), `${family} ${theme} ${part} y`)
        .toBeLessThanOrEqual(2);
    }
    await expect
      .soft(specimen("Navigation").locator("a").first())
      .toHaveCSS("text-decoration-line", "none", { timeout: 200 });
    for (const family of ["Card", "Media", "Table", "Notification", "List"]) {
      const bars = await specimen(family, "Loading")
        .locator(".span-rec-skeleton i")
        .evaluateAll((nodes) =>
          nodes.map((el) => Math.round(el.getBoundingClientRect().width)),
        );
      expect.soft(bars, `${family} loading`).toEqual([164, 268, 210]);
    }
    await expect
      .soft(specimen("Media", "Loading").locator("figcaption"))
      .toHaveCount(0, { timeout: 200 });
  }
});

test("shelf artwork uses the Figma primary for each specimen, not the OS theme", async ({
  page,
}) => {
  await page.goto("/components", { waitUntil: "networkidle" });
  for (const [theme, rgb] of [
    ["Light", [0, 102, 83]],
    ["Dark", [113, 227, 192]],
  ] as const) {
    const pixel = await page
      .locator(`#Media-${theme}-Default img`)
      .evaluate(async (img: HTMLImageElement) => {
        await img.decode();
        const ctx = document.createElement("canvas").getContext("2d")!;
        ctx.drawImage(img, 0, 0);
        return Array.from(ctx.getImageData(88, 16, 1, 1).data).slice(0, 3);
      });
    expect(pixel).toEqual(rgb);
  }
});

test("navigation fits one row at normal zoom and keeps focus visible on Ink", async ({
  page,
}) => {
  for (const mode of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: mode });
    await page.goto("/navigation", { waitUntil: "networkidle" });
    for (const width of [320, 375, 767, 768, 799, 800, 1023, 1024, 1280]) {
      await page.setViewportSize({ width, height: 820 });
      const header = page.locator(".span-nav-header");
      const height = await header.evaluate((e) => e.clientHeight);
      expect.soft(height, `${width} ${mode}`).toBeLessThanOrEqual(76);
      const mark = header.locator(".span-brand img:visible");
      await expect(mark).toHaveCount(1);
      expect
        .soft(await mark.getAttribute("src"))
        .toContain(
          mode === "dark"
            ? width < 768
              ? "Mark-Sun"
              : "Reverse"
            : width < 768
              ? "Mark-Tide"
              : "Lockup",
        );
    }
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const select = page.getByLabel("Theme");
    await select.focus();
    await expect(select).toHaveCSS("outline-width", "3px");
    // Poll: the ring colour settles with the theme class on slower runners.
    await expect
      .poll(() => select.evaluate((el) => getComputedStyle(el).outlineColor))
      .toBe(mode === "dark" ? "rgb(159, 191, 255)" : "rgb(51, 91, 206)");
  }
});
