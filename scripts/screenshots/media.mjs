// README media: screenshots and a short animation of the app in mock IPC mode.
//
//   pnpm media                 # everything, written to docs/media/
//   pnpm media graph diff      # only these shots
//
// The fake backend serves made-up repositories and people, so no real data can leak in.
// The clock is fixed, so dates in the shots do not change from one run to the next.
// The animation (GIF, MP4, WebM) needs ffmpeg on PATH; without it, it is skipped.
import { chromium } from "playwright";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const OUT = resolve("docs/media");
const PORT = 1430;
const BASE = `http://localhost:${PORT}`;
const FIXED_TIME = new Date("2026-12-17T09:30:00Z");
const VIEWPORT = { width: 1440, height: 900 };

/** Opens the demo repository that has the richest graph. */
async function openRepo(page) {
  await page.getByText("aurora-web", { exact: true }).click();
  await page.getByRole("option", { name: /^Merge branch 'feature\/sync'/ }).waitFor();
  await page.waitForTimeout(400);
}

/** Each shot starts on the welcome screen and leaves the page as it should be captured. */
const shots = {
  welcome: async () => {},
  graph: openRepo,
  commit: async (page) => {
    await openRepo(page);
    await page.getByRole("option", { name: /^Retry failed uploads/ }).click();
    await page.waitForTimeout(600);
  },
  diff: async (page) => {
    await openRepo(page);
    await page
      .getByRole("grid", { name: "Unstaged files" })
      .getByText("tasks.ts", { exact: true })
      .click();
    await page.locator(".monaco-editor .view-line").first().waitFor();
    await page.waitForTimeout(500);
  },
  conflict: async (page) => {
    await openRepo(page);
    await page.getByTitle("refs/heads/feature/sync", { exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Merge feature\/sync into main/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Merge", exact: true }).click();
    await page.getByText("src/sync/queue.ts").first().click();
    await page.getByText("Merge tool").waitFor();
    await page.waitForTimeout(800);
  },
  palette: async (page) => {
    await openRepo(page);
    await page.keyboard.press("Control+KeyP");
    await page.keyboard.type("br");
  },
  agents: async (page) => {
    await openRepo(page);
    await page.getByRole("tab", { name: "Agents" }).click();
    await page.waitForTimeout(400);
  },
};

/** The animation: browse the graph, look at a change, stage it and write the message. */
async function tour(page) {
  await page.waitForTimeout(800);
  await page.getByText("aurora-web", { exact: true }).click();
  await page.getByRole("option", { name: /^Merge branch 'feature\/sync'/ }).waitFor();
  await page.waitForTimeout(1200);
  for (const name of [/^Retry failed uploads/, /^Color picker/, /^Migrate storage/]) {
    await page.getByRole("option", { name }).click();
    await page.waitForTimeout(1100);
  }
  await page.getByRole("option", { name: /^Work in progress/ }).click();
  await page.waitForTimeout(700);
  await page
    .getByRole("grid", { name: "Unstaged files" })
    .getByText("tasks.ts", { exact: true })
    .click();
  await page.locator(".monaco-editor .view-line").first().waitFor();
  await page.waitForTimeout(2200);
  await page.getByText("Stage file", { exact: true }).click();
  await page.waitForTimeout(900);
  await page.getByPlaceholder("Summary").click();
  await page.keyboard.type("Keep tasks sorted after a sync", { delay: 45 });
  await page.waitForTimeout(1500);
}

async function serverUp() {
  try {
    return (await fetch(BASE)).ok;
  } catch {
    return false;
  }
}

/** Starts the mock frontend on its own port, so a running `pnpm dev:mock` is left alone. */
async function startServer() {
  const child = spawn(
    `pnpm --filter @arbor/desktop exec vite --mode mock --port ${PORT} --strictPort`,
    { shell: true, stdio: "ignore", detached: process.platform !== "win32" },
  );
  for (let i = 0; i < 120 && !(await serverUp()); i++) await new Promise((r) => setTimeout(r, 500));
  if (!(await serverUp())) throw new Error(`the mock frontend did not start on ${BASE}`);
  return () => {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      process.kill(-child.pid);
    }
  };
}

async function newContext(browser, theme, extra = {}) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    reducedMotion: "reduce",
    locale: "en-US",
    timezoneId: "UTC",
    ...extra,
  });
  await context.clock.setFixedTime(FIXED_TIME);
  await context.addInitScript((t) => {
    localStorage.setItem(
      "arbor-ui",
      JSON.stringify({ state: { theme: t, zoom: 1, onboarded: true }, version: 0 }),
    );
  }, theme);
  return context;
}

async function open(context) {
  const page = await context.newPage();
  await page.goto(`${BASE}/?lang=en&mock-media`);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(300);
  return page;
}

function hasFfmpeg() {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Records the tour as a series of screenshots rather than a screen video: the frames stay
 * sharp and the still ones cost almost nothing in the GIF.
 */
async function recordTour(browser) {
  if (!hasFfmpeg()) {
    console.warn("ffmpeg not found: the tour animation was not made");
    return;
  }
  const tmp = join(OUT, ".frames");
  await rm(tmp, { recursive: true, force: true });
  await mkdir(tmp);
  const context = await newContext(browser, "dark");
  const page = await open(context);
  const frames = [];
  let recording = true;
  const recorder = (async () => {
    while (recording) {
      const name = `${String(frames.length).padStart(5, "0")}.png`;
      const at = Date.now();
      await page.screenshot({ path: join(tmp, name) });
      frames.push({ name, at });
    }
  })();
  await tour(page);
  recording = false;
  await recorder;
  await context.close();

  // Each frame lasts until the next one was taken.
  const list = ["ffconcat version 1.0"];
  frames.forEach((f, i) => {
    const next = frames[i + 1]?.at ?? f.at + 1500;
    list.push(`file '${f.name}'`, `duration ${((next - f.at) / 1000).toFixed(3)}`);
  });
  list.push(`file '${frames.at(-1).name}'`);
  const concat = join(tmp, "frames.txt");
  await writeFile(concat, list.join("\n"));

  const ff = (...args) =>
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-i", concat, ...args]);
  const mp4 = join(OUT, "tour.mp4");
  ff(
    "-vf",
    "fps=25",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-crf",
    "24",
    "-movflags",
    "+faststart",
    mp4,
  );
  console.log("wrote", mp4);
  const webm = join(OUT, "tour.webm");
  ff("-vf", "fps=25", "-c:v", "libvpx-vp9", "-crf", "36", "-b:v", "0", webm);
  console.log("wrote", webm);
  // One palette for the whole clip, no dithering: flat UI colours compress best.
  const gif = join(OUT, "tour.gif");
  ff(
    "-vf",
    "fps=10,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle",
    gif,
  );
  await rm(tmp, { recursive: true, force: true });
  const size = (await stat(gif)).size;
  console.log("wrote", gif, `(${(size / 1e6).toFixed(1)} MB)`);
  if (size > 5e6) throw new Error("tour.gif is over 5 MB: shorten the tour");
}

const only = process.argv.slice(2);
await mkdir(OUT, { recursive: true });
const stop = (await serverUp()) ? null : await startServer();
const browser = await chromium.launch();
try {
  for (const theme of ["dark", "light"]) {
    for (const [name, shot] of Object.entries(shots)) {
      if (only.length && !only.includes(name)) continue;
      // A fresh context per shot: open tabs are remembered in local storage.
      const context = await newContext(browser, theme, { deviceScaleFactor: 2 });
      const page = await open(context);
      await shot(page);
      await page.waitForTimeout(300);
      const file = join(OUT, `${name}-${theme}@2x.png`);
      await page.screenshot({ path: file });
      console.log("wrote", file);
      await context.close();
    }
  }
  if (!only.length || only.includes("tour")) await recordTour(browser);
} finally {
  await browser.close();
  stop?.();
}
