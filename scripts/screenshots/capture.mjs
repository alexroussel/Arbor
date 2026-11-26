// Captures UI screenshots from the frontend running in mock IPC mode.
//
//   pnpm dev:mock                      # in another terminal
//   node scripts/screenshots/capture.mjs [outDir] [--base=http://localhost:1420] [--scale=1]
//
// Phase deliverables live in docs/screenshots/phase-N/; README media in docs/media/.
import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const flag = (name, fallback) =>
  args
    .find((a) => a.startsWith(`--${name}=`))
    ?.split("=")
    .slice(1)
    .join("=") ?? fallback;
const outDir = resolve(args.find((a) => !a.startsWith("--")) ?? "docs/screenshots/phase-0");
const base = flag("base", "http://localhost:1420");
const scale = Number(flag("scale", "1"));

const THEMES = ["dark", "light"];

/** Each scenario prepares the page; the capture happens afterwards. */
const scenarios = {
  welcome: async () => {},
  "clone-dialog": async (page) => {
    await page.getByRole("button", { name: /clone a repository/i }).click();
    await page
      .getByRole("dialog")
      .getByRole("textbox")
      .first()
      .fill("https://example.com/demo/aurora-web.git");
  },
  "init-dialog": async (page) => {
    await page.getByRole("button", { name: /start a new repository/i }).click();
    await page.getByRole("dialog").waitFor();
  },
  "recent-search": async (page) => {
    await page.keyboard.press("Control+Alt+KeyF");
    await page.keyboard.type("orb");
  },
  "repo-open": async (page) => {
    await page.getByText("lumen-api", { exact: true }).click();
    await page.getByText(/is open/).waitFor();
  },
  "git-missing": { query: "mock-git-missing" },
  "zoom-200": async (page) => {
    for (let i = 0; i < 7; i++) await page.keyboard.press("Control+Equal");
  },
};

await mkdir(outDir, { recursive: true });
const browser = await chromium.launch();
for (const theme of THEMES) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: scale,
    reducedMotion: "reduce",
    locale: "en-US",
  });
  await context.addInitScript((t) => {
    localStorage.setItem("arbor-ui", JSON.stringify({ state: { theme: t, zoom: 1 }, version: 0 }));
  }, theme);
  for (const [name, scenario] of Object.entries(scenarios)) {
    const page = await context.newPage();
    const query = typeof scenario === "object" ? `&${scenario.query}` : "";
    await page.goto(`${base}/?lang=en${query}`);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(400);
    if (typeof scenario === "function") await scenario(page);
    await page.waitForTimeout(350);
    const suffix = scale > 1 ? `@${scale}x` : "";
    const file = join(outDir, `${name}-${theme}${suffix}.png`);
    await page.screenshot({ path: file });
    console.log("wrote", file);
    await page.close();
  }
  await context.close();
}
await browser.close();
