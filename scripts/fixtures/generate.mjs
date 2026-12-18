#!/usr/bin/env node
// Generates fixture repositories for tests, benchmarks and demos.
//
//   node scripts/fixtures/generate.mjs [name…] [--out=target/fixtures] [--force]
//
// Without names, every fixture is generated. Output is deterministic: fixed authors,
// fixed timestamps, no network access.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const outRoot = resolve(args.find((a) => a.startsWith("--out="))?.slice(6) ?? "target/fixtures");
const force = args.includes("--force");
const wanted = args.filter((a) => !a.startsWith("--"));

const AUTHORS = [
  ["Ada Lovegood", "ada@example.invalid"],
  ["Brook Ito", "brook@example.invalid"],
  ["Cyrus Vale", "cyrus@example.invalid"],
  ["Dana Okafor", "dana@example.invalid"],
  ["Emil Strand", "emil@example.invalid"],
];
const EPOCH = 1_700_000_000; // fixed base timestamp (2023-11-14)

function git(cwd, argv, { env = {}, input } = {}) {
  try {
    return execFileSync("git", argv, {
      cwd,
      input,
      env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", ...env },
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 1 << 28,
    }).toString();
  } catch (e) {
    throw new Error(
      `git ${argv.join(" ")} failed in ${cwd}: ${e.stderr?.toString().trim() ?? e.message}`,
    );
  }
}

function author(i, t) {
  const [name, email] = AUTHORS[i % AUTHORS.length];
  const date = `${EPOCH + t * 3600} +0000`;
  return {
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: email,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: email,
    GIT_COMMITTER_DATE: date,
  };
}

/** Small helper around a fresh repository. */
function repo(dir) {
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  git(dir, ["config", "tag.gpgsign", "false"]);
  let clock = 0;
  return {
    dir,
    write(file, content) {
      const path = join(dir, file);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, content);
    },
    commit(message, who = clock) {
      git(dir, ["add", "-A"]);
      git(dir, ["commit", "-q", "--allow-empty", "-m", message], { env: author(who, clock++) });
    },
    merge(branch, message, who = clock) {
      git(dir, ["merge", "-q", "--no-ff", "-m", message, branch], { env: author(who, clock++) });
    },
    run(...argv) {
      return git(dir, argv, { env: author(0, clock++) });
    },
  };
}

const fixtures = {
  /** Realistic small project used by the mock backend and README media. */
  demo(dir) {
    const origin = `${dir}-origin`;
    rmSync(origin, { recursive: true, force: true });
    git(outRoot, ["init", "-q", "--bare", "-b", "main", origin]);
    const r = repo(dir);
    r.run("remote", "add", "origin", origin);
    const file = (path, lines) => r.write(path, lines.join("\n") + "\n");
    let n = 0;
    const work = (path, message, who) => {
      n++;
      file(path, [`// ${message}`, `export const revision = ${n};`]);
      r.commit(message, who);
    };
    file("README.md", ["# Orchard", "", "A tiny task tracker."]);
    file("package.json", ['{ "name": "orchard", "version": "0.1.0" }']);
    r.commit("Initial commit", 0);
    work("src/app.ts", "Scaffold application shell", 0);
    work("src/tasks.ts", "Add task model", 1);
    work("src/storage.ts", "Persist tasks in local storage", 1);
    r.run("tag", "-a", "v0.1.0", "-m", "First preview");

    r.run("switch", "-q", "-c", "feature/due-dates");
    work("src/due.ts", "Add due date field", 2);
    work("src/due.ts", "Show overdue badge", 2);
    r.run("switch", "-q", "main");
    work("src/app.ts", "Fix sidebar overflow on small screens", 3);
    r.run("switch", "-q", "-c", "fix/empty-title");
    work("src/tasks.ts", "Reject tasks with an empty title", 4);
    r.run("switch", "-q", "main");
    r.merge("feature/due-dates", "Merge branch 'feature/due-dates'", 2);
    work("src/due.ts", "Sort tasks by due date", 2);
    r.merge("fix/empty-title", "Merge branch 'fix/empty-title'", 4);
    r.run("tag", "-a", "v0.2.0", "-m", "Due dates");
    r.run("push", "-q", "origin", "main", "--tags");

    r.run("switch", "-q", "-c", "feature/tags");
    work("src/labels.ts", "Introduce labels", 1);
    work("src/labels.ts", "Filter tasks by label", 1);
    r.run("push", "-q", "-u", "origin", "feature/tags");
    work("src/labels.ts", "Color picker for labels", 1);

    r.run("switch", "-q", "-c", "feature/sync", "main");
    work("src/sync.ts", "Sync engine skeleton", 3);
    work("src/sync.ts", "Retry failed uploads", 3);
    r.run("push", "-q", "-u", "origin", "feature/sync");

    r.run("switch", "-q", "main");
    work("src/app.ts", "Keyboard shortcuts for quick add", 0);
    work("docs/usage.md", "Document keyboard shortcuts", 4);
    r.run("switch", "-q", "-c", "release/0.3", "main");
    work("package.json", "Bump version to 0.3.0-rc.1", 0);
    r.run("switch", "-q", "main");
    r.merge("feature/sync", "Merge branch 'feature/sync'", 3);
    work("src/storage.ts", "Migrate storage schema to v2", 1);
    r.run("push", "-q", "origin", "main", "release/0.3");
    work("src/app.ts", "Polish empty state illustration", 2);
    work("src/tasks.ts", "Undo task deletion", 0);

    r.run("switch", "-q", "-c", "experiment/offline", "HEAD~1");
    work("src/offline.ts", "Spike: offline queue", 4);
    r.run("switch", "-q", "main");

    file("src/app.ts", ["// work in progress", "export const revision = 99;"]);
    r.run("stash", "push", "-q", "-m", "WIP on theme switcher");
    file("src/tasks.ts", ["// editing tasks", "export const revision = 100;"]);
    file("notes.txt", ["untracked notes"]);
  },
  linear(dir) {
    const r = repo(dir);
    for (let i = 0; i < 30; i++) {
      r.write(
        "CHANGELOG.md",
        `# Changelog\n\n${Array.from({ length: i + 1 }, (_, k) => `- change ${k}`).join("\n")}\n`,
      );
      r.commit(`Add change ${i}`, i);
    }
    r.run("tag", "v1.0.0");
  },

  "branches-50"(dir) {
    const r = repo(dir);
    r.write("README.md", "# Many branches\n");
    r.commit("Initial commit");
    for (let b = 0; b < 50; b++) {
      const kind = ["feature", "fix", "chore", "release"][b % 4];
      r.run("checkout", "-q", "-b", `${kind}/topic-${String(b).padStart(2, "0")}`, "main");
      for (let c = 0; c < 1 + (b % 3); c++) {
        r.write(`src/${kind}-${b}.txt`, `branch ${b} commit ${c}\n`);
        r.commit(`${kind}: work ${b}.${c}`, b + c);
      }
      r.run("checkout", "-q", "main");
      if (b % 5 === 0)
        r.merge(`${kind}/topic-${String(b).padStart(2, "0")}`, `Merge ${kind}/topic-${b}`);
      else if (b % 7 === 0) {
        r.write("README.md", `# Many branches\n\nmain moved at ${b}\n`);
        r.commit(`Update README (${b})`);
      }
    }
  },

  "criss-cross"(dir) {
    const r = repo(dir);
    r.write("a.txt", "base\n");
    r.commit("Base");
    r.run("branch", "left");
    r.run("branch", "right");
    for (let round = 0; round < 4; round++) {
      r.run("checkout", "-q", "left");
      r.write(`left-${round}.txt`, `${round}\n`);
      r.commit(`Left work ${round}`, 1);
      r.run("checkout", "-q", "right");
      r.write(`right-${round}.txt`, `${round}\n`);
      r.commit(`Right work ${round}`, 2);
      // Merge each side into the other from the same pre-merge tips: criss-cross.
      const leftTip = r.run("rev-parse", "left").trim();
      const rightTip = r.run("rev-parse", "right").trim();
      r.run("checkout", "-q", "left");
      r.merge(rightTip, `Merge right into left (${round})`, 1);
      r.run("checkout", "-q", "right");
      r.merge(leftTip, `Merge left into right (${round})`, 2);
    }
    r.run("checkout", "-q", "main");
    r.merge("left", "Merge left");
    r.merge("right", "Merge right");
  },

  async "commits-100k"(dir) {
    // 100,000 commits and 300 branches via fast-import (seconds instead of minutes).
    mkdirSync(dir, { recursive: true });
    git(dir, ["init", "-q", "-b", "main"]);
    const TOTAL = 100_000;
    const BRANCHES = 300;
    const chunks = [];
    let mark = 0;
    const commitCmd = (ref, msg, from, merge, fileLine) => {
      mark++;
      const [name, email] = AUTHORS[mark % AUTHORS.length];
      const when = EPOCH + mark * 60;
      const data = Buffer.byteLength(msg);
      let s = `commit ${ref}\nmark :${mark}\ncommitter ${name} <${email}> ${when} +0000\ndata ${data}\n${msg}\n`;
      if (from) s += `from :${from}\n`;
      if (merge) s += `merge :${merge}\n`;
      s += `M 644 inline file-${mark % 97}.txt\ndata ${Buffer.byteLength(fileLine)}\n${fileLine}\n\n`;
      chunks.push(s);
      return mark;
    };
    let mainTip = 0;
    const perBranch = Math.floor((TOTAL * 0.4) / BRANCHES);
    const mainCommits = TOTAL - perBranch * BRANCHES;
    const forkEvery = Math.floor(mainCommits / BRANCHES);
    let made = 0;
    let branch = 0;
    for (let i = 0; i < mainCommits; i++) {
      mainTip = commitCmd(
        "refs/heads/main",
        `Main commit ${i}`,
        mainTip || null,
        null,
        `main ${i}\n`,
      );
      made++;
      if (i > 0 && i % forkEvery === 0 && branch < BRANCHES) {
        let tip = mainTip;
        const name = `refs/heads/${["feature", "fix", "chore"][branch % 3]}/b${String(branch).padStart(3, "0")}`;
        for (let c = 0; c < perBranch; c++) {
          tip = commitCmd(name, `Branch ${branch} commit ${c}`, tip, null, `b${branch} ${c}\n`);
          made++;
        }
        // Merge two thirds of the branches back into main.
        if (branch % 3 !== 2) {
          mainTip = commitCmd(
            "refs/heads/main",
            `Merge branch b${branch}`,
            mainTip,
            tip,
            `merge ${branch}\n`,
          );
        }
        branch++;
      }
    }
    await new Promise((resolvePromise, reject) => {
      const p = spawn("git", ["fast-import", "--quiet"], {
        cwd: dir,
        stdio: ["pipe", "inherit", "inherit"],
      });
      p.on("error", reject);
      p.on("exit", (code) =>
        code === 0 ? resolvePromise() : reject(new Error(`fast-import ${code}`)),
      );
      p.stdin.end(chunks.join(""));
    });
    git(dir, ["checkout", "-q", "-f", "main"]);
    console.log(`  ${made} commits on ${branch} branches (+ merges)`);
  },

  conflicts(dir) {
    const r = repo(dir);
    r.write(
      "app.js",
      "export const title = 'Base';\nexport const color = 'blue';\nexport const size = 10;\n",
    );
    r.write("README.md", "# App\n\nBase readme.\n");
    r.write("config.json", '{\n  "port": 3000,\n  "debug": false\n}\n');
    r.commit("Initial version");
    r.run("checkout", "-q", "-b", "feature/redesign");
    r.write(
      "app.js",
      "export const title = 'Redesign';\nexport const color = 'green';\nexport const size = 12;\n",
    );
    r.write("README.md", "# App\n\nRedesigned readme.\n");
    r.write("config.json", '{\n  "port": 8080,\n  "debug": true\n}\n');
    r.commit("Redesign the app", 1);
    r.run("checkout", "-q", "main");
    r.write(
      "app.js",
      "export const title = 'Hotfix';\nexport const color = 'red';\nexport const size = 10;\n",
    );
    r.write("README.md", "# App\n\nHotfixed readme.\n");
    r.write("config.json", '{\n  "port": 3001,\n  "debug": false\n}\n');
    r.commit("Hotfix on main", 2);
    // Merging feature/redesign into main conflicts in 3 files.
  },

  submodules(dir) {
    const lib = join(dir, "..", "submodules-lib");
    const l = repo(lib);
    l.write("lib.txt", "library v1\n");
    l.commit("Library v1");
    const r = repo(dir);
    r.write("README.md", "# Parent\n");
    r.commit("Parent init");
    git(dir, [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      "-q",
      lib.replace(/\\/g, "/"),
      "vendor/lib",
    ]);
    r.commit("Add submodule");
    l.write("lib.txt", "library v2\n");
    l.commit("Library v2");
  },

  lfs(dir) {
    const r = repo(dir);
    let hasLfs = true;
    try {
      git(dir, ["lfs", "install", "--local"]);
    } catch {
      hasLfs = false;
      console.warn("lfs: git-lfs is not installed; the binaries are committed as plain files");
      // A global `git lfs install` left behind would still call the missing filter.
      for (const key of ["process", "clean", "smudge"])
        git(dir, ["config", `filter.lfs.${key}`, ""]);
      git(dir, ["config", "filter.lfs.required", "false"]);
    }
    r.write(
      ".gitattributes",
      "*.bin filter=lfs diff=lfs merge=lfs -text\n*.psd filter=lfs diff=lfs merge=lfs -text\n",
    );
    r.commit("Track binaries with LFS");
    r.write("assets/blob.bin", Buffer.alloc(4096, 7));
    r.commit(
      hasLfs ? "Add LFS asset" : "Add asset (git-lfs not installed: stored as a regular blob)",
    );
  },

  worktrees(dir) {
    const r = repo(dir);
    r.write("main.txt", "main\n");
    r.commit("Initial");
    r.run("branch", "feature/a");
    r.run("branch", "feature/b");
    const wtA = join(dir, "..", "worktrees-a");
    const wtB = join(dir, "..", "worktrees-b");
    r.run("worktree", "add", "-q", wtA, "feature/a");
    r.run("worktree", "add", "-q", wtB, "feature/b");
    writeFileSync(join(wtA, "wip.txt"), "uncommitted work in worktree A\n");
  },

  renames(dir) {
    const r = repo(dir);
    const body = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n") + "\n";
    r.write("src/old_name.rs", body);
    r.write("docs/guide.md", "# Guide\n" + body);
    r.commit("Add files");
    r.run("mv", "src/old_name.rs", "src/new_name.rs");
    r.commit("Rename old_name to new_name");
    r.run("mv", "docs/guide.md", "docs/user-guide.md");
    r.write("docs/user-guide.md", "# User guide\n" + body + "extra\n");
    r.commit("Rename and edit guide");
    mkdirSync(join(dir, "lib"), { recursive: true });
    r.run("mv", "src/new_name.rs", "lib/core.rs");
    r.commit("Move into lib/");
  },
};

const names = wanted.length ? wanted : Object.keys(fixtures);
for (const n of names) {
  if (!fixtures[n]) {
    console.error(`unknown fixture "${n}". Available: ${Object.keys(fixtures).join(", ")}`);
    process.exit(1);
  }
}
mkdirSync(outRoot, { recursive: true });
// One fixture failing (a tool missing on this machine) does not stop the others.
const failed = [];
for (const name of names) {
  const dir = join(outRoot, name);
  if (existsSync(dir)) {
    if (!force) {
      console.log(`skip ${name} (exists; use --force to regenerate)`);
      continue;
    }
    rmSync(dir, { recursive: true, force: true });
    for (const extra of ["-lib", "-a", "-b", "-origin"])
      rmSync(dir + extra, { recursive: true, force: true });
  }
  const started = Date.now();
  const tmp = `${dir}.tmp`;
  rmSync(tmp, { recursive: true, force: true });
  console.log(`generating ${name}…`);
  // Worktrees and submodules reference sibling folders by absolute path, so build in place.
  const inPlace = ["worktrees", "submodules", "demo"].includes(name);
  try {
    await fixtures[name](inPlace ? dir : tmp);
  } catch (e) {
    console.error(`  failed: ${e.message}`);
    failed.push(name);
    rmSync(inPlace ? dir : tmp, { recursive: true, force: true });
    continue;
  }
  if (!inPlace) renameSync(tmp, dir);
  console.log(`  done in ${((Date.now() - started) / 1000).toFixed(1)} s → ${dir}`);
}
if (failed.length) {
  console.error(`failed: ${failed.join(", ")}`);
  process.exit(1);
}
