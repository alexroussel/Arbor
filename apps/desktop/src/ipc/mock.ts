/**
 * In-browser fake backend, used when the app runs outside Tauri (`pnpm dev:mock`),
 * for visual regression tests and README media. It implements the exact `Commands`
 * type generated from Rust, so any drift is a compile error.
 */
import { createMockTerminals } from "./mockTerminal";
import type {
  Backend,
  Commands,
  OpEventListener,
  OpenRequest,
  RecentRepo,
  RepoInfo,
  Result,
} from "./types";
import recentFixture from "./fixtures/recent-repos.json";
import graphFixture from "./fixtures/graph-demo.json";
import { isImagePath } from "../lib/files";
import type {
  AiStatus,
  HostScope,
  ModelSuggestion,
  AiText,
  AiRequest,
  AgentCard,
  AgentSession,
  ComposeUnit,
  ComposedCommit,
  MergeRegion,
  InboxItem,
  RepoSummary,
  Issue,
  PullComment,
  PullCommit,
  PullFile,
  PullRequest,
  Account,
  BlameCommit,
  ProviderKind,
  FlowConfig,
  LfsStatus,
  Profile,
  SigningConfig,
  HistoryFile,
  CommitFile,
  RemoteInfo,
  RestorePoint,
  EntrySummary,
  FileChange,
  GraphRef,
  GraphRow,
  OpOutcome,
  OpStatus,
  PausedOp,
  PausedState,
  Submodule,
  WorkingStatus,
  Worktree,
} from "./bindings";

// Demo history generated from the `demo` fixture repo by `examples/dump_graph.rs`.
// Timestamps are shifted so the newest commit is a few minutes old.
const demoRows = graphFixture.rows as GraphRow[];
const demoRefs = graphFixture.refs as GraphRef[];
/** Local branches deleted during the session. */
const deletedBranches = new Set<string>();
/** Local branches created during the session. */
const createdBranches: GraphRef[] = [];

/** A rough `.gitignore` matcher for the mock: `*`, `?`, leading and trailing `/`. */
function ignoredBy(pattern: string): (path: string) => boolean {
  const p = pattern.trim();
  const anchored = p.startsWith("/");
  const dir = p.endsWith("/");
  const body = p.replace(/^\//, "").replace(/\/$/, "");
  let re = "";
  const chars = [...body];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i] ?? "";
    if (c === "\\" && i + 1 < chars.length)
      re += (chars[++i] ?? "").replace(/[.*+?^${}()|[\]\\]/, "\\$&");
    else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/, "\\$&");
  }
  const rx = new RegExp(
    `${anchored || body.includes("/") ? "^" : "(^|/)"}${re}${dir ? "/" : "($|/)"}`,
  );
  return (path) => rx.test(path);
}

const ok = <T>(data: T): Result<T, never> => ({ status: "ok", data });

/** Same rules as `arbor_core::ai::host_scope`, close enough for the mock. */
function mockHostScope(url: string): HostScope {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return "invalid";
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname) return "invalid";
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1") return "loopback";
  const v4 = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 127) return "loopback";
    const local =
      a === 10 ||
      (a === 172 && b >= 16 && b < 32) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b < 128);
    return local ? "private" : "public";
  }
  if (host.includes(":")) return /^(fc|fd|fe[89ab])/.test(host) ? "private" : "public";
  return "name";
}

const mockOllama: AiStatus = {
  version: "0.40.1",
  models: [
    { name: "gemma3:4b", size: 3338801804, parameterSize: "4.3B", family: "gemma3" },
    { name: "llama3.2:3b", size: 2019393189, parameterSize: "3.2B", family: "llama" },
    { name: "qwen2.5-coder:7b", size: 4683087332, parameterSize: "7.6B", family: "qwen2" },
  ],
};

const GIB = 1024 ** 3;
const MOCK_SUGGESTIONS: ModelSuggestion[] = [
  {
    name: "qwen2.5-coder:1.5b",
    download: 1.0e9,
    minMemory: 4 * GIB,
    fits: true,
    recommended: false,
  },
  { name: "qwen2.5-coder:3b", download: 1.9e9, minMemory: 8 * GIB, fits: true, recommended: false },
  { name: "qwen2.5-coder:7b", download: 4.7e9, minMemory: 16 * GIB, fits: true, recommended: true },
  {
    name: "qwen2.5-coder:14b",
    download: 9.0e9,
    minMemory: 32 * GIB,
    fits: false,
    recommended: false,
  },
];

const mockOpenAi: AiStatus = {
  version: null,
  models: [
    { name: "gemma-3-4b-it", size: null, parameterSize: null, family: null },
    { name: "qwen2.5-coder-7b-instruct", size: null, parameterSize: null, family: null },
  ],
};
const err = (code: string, message: string) =>
  ({ status: "error", error: { code, message } }) as const;
/** The regions of every mock conflicted file (`name` is its base name). */
/** The demo changes cut like the commit composer does: hunks of text files, whole files. */
function composeUnits(): ComposeUnit[] {
  const hunk = (path: string, header: string, lines: string[]) => ({
    path,
    oldPath: null,
    status: "modified" as const,
    hunk: true,
    header,
    lines,
    added: lines.filter((l) => l.startsWith("+")).length,
    removed: lines.filter((l) => l.startsWith("-")).length,
  });
  const file = (path: string, status: ComposeUnit["status"], lines: string[] = []) => ({
    path,
    oldPath: null,
    status,
    hunk: false,
    header: "",
    lines,
    added: lines.length,
    removed: 0,
  });
  const units = [
    hunk("src/tasks.ts", "@@ -4,6 +4,7 @@ export interface Task {", [
      " export interface Task {",
      "   id: string;",
      "   title: string;",
      "   done: boolean;",
      "+  due?: Date;",
      " }",
    ]),
    hunk("src/tasks.ts", "@@ -10,7 +11,8 @@ export function addTask(", [
      " export function addTask(tasks: Task[], title: string): Task[] {",
      "-  const task = { id: crypto.randomUUID(), title, done: false };",
      '+  if (!title.trim()) throw new Error("empty title");',
      "+  const task = { id: crypto.randomUUID(), title: title.trim(), done: false };",
      "   return [...tasks, task];",
      " }",
    ]),
    hunk("src/tasks.ts", "@@ -19,5 +21,6 @@ export function remove(", [
      " export function remove(tasks: Task[], id: string): Task[] {",
      "-  return tasks.filter((t) => t.id !== id);",
      "+  const next = tasks.filter((t) => t.id !== id);",
      "+  saveTasks(next);",
      "+  return next;",
      " }",
    ]),
    hunk("src/app.ts", "@@ -28,6 +28,9 @@ function TaskRow({ task }: Props) {", [
      "   return (",
      '     <li className="task">',
      "       <span>{task.title}</span>",
      "+      {task.due && (",
      '+        <time className="due">{formatDue(task.due)}</time>',
      "+      )}",
      "     </li>",
    ]),
    hunk("src/app.ts", "@@ -52,4 +55,6 @@ export function App() {", [
      "   const [tasks, setTasks] = useState(loadTasks);",
      "+  const [theme, setTheme] = useState(loadTheme);",
      "+  useEffect(() => applyTheme(theme), [theme]);",
      "   return (",
    ]),
    file("src/theme.ts", "added", [
      '+export type Theme = "light" | "dark";',
      "+",
      "+export function loadTheme(): Theme {",
      '+  return (localStorage.getItem("theme") as Theme) ?? "dark";',
      "+}",
      "+",
      "+export function applyTheme(theme: Theme) {",
      "+  document.documentElement.dataset.theme = theme;",
      "+}",
    ]),
    file("docs/old-usage.md", "deleted"),
    file("notes.txt", "added", ["+- ask Dana about the sync queue", "+- due dates: time zones?"]),
    file("assets/logo.png", "binary"),
  ];
  return units.map((u, id) => ({ id, ...u }));
}

function conflictRegions(name: string): MergeRegion[] {
  return [
    {
      kind: "same",
      lines: [
        `// ${name}`,
        'import { Task } from "./tasks";',
        "",
        "export function sync(tasks: Task[]) {",
      ],
    },
    {
      kind: "conflict",
      ours: ["  const queue = createQueue({ retries: 3 });", "  queue.push(...tasks);"],
      base: ["  const queue = createQueue();", "  queue.push(...tasks);"],
      theirs: ["  const queue = new SyncQueue(tasks);", "  queue.onError(retryLater);"],
    },
    {
      kind: "same",
      lines: ["  return queue.flush();", "}", "", "export function reset() {"],
    },
    {
      kind: "conflict",
      ours: ["  clearCache();"],
      base: [],
      theirs: ["  storage.clear();", '  emit("reset");'],
    },
    { kind: "same", lines: ["}"] },
  ];
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nameOf = (path: string) =>
  path
    .replace(/[/\\]+$/, "")
    .split(/[/\\]/)
    .pop() ?? path;

/**
 * Synthetic 100,200-row history (`?mock-large`) for rendering benchmarks: main in lane 0,
 * a side branch in lane 1 merged back every 50 commits.
 */
const LARGE_TOTAL = 100_200;
function largeRow(i: number, nowSec: number): GraphRow {
  const k = i % 50;
  const side = k >= 10 && k < 20;
  const edges: GraphRow["edges"] =
    k === 9
      ? [
          [0, 0, 0],
          [0, 1, 3],
        ]
      : k === 19
        ? [
            [0, 0, 0],
            [1, 0, 3],
          ]
        : side
          ? [
              [0, 0, 0],
              [1, 1, 3],
            ]
          : [[0, 0, 0]];
  const names = ["Ada Lovegood", "Brook Ito", "Cyrus Vale", "Dana Okafor", "Emil Strand"];
  const name = names[i % names.length] ?? "Ada Lovegood";
  return {
    sha: ((i * 2654435761) >>> 0).toString(16).padStart(8, "0").repeat(5),
    lane: side ? 1 : 0,
    color: side ? 3 : 0,
    kind: k === 9 ? "merge" : "commit",
    parents: i + 1 < LARGE_TOTAL ? [i + 1] : [],
    edges: i + 1 < LARGE_TOTAL ? edges : [],
    summary:
      k === 9
        ? `Merge branch 'topic-${Math.floor(i / 50)}'`
        : `Commit ${LARGE_TOTAL - i}: refine module ${i % 97}`,
    authorName: name,
    authorEmail: `${name.split(" ")[0]?.toLowerCase()}@example.invalid`,
    authorTime: nowSec - i * 600,
  };
}

export function createMockBackend(
  options: {
    latencyMs?: number;
    gitMissing?: boolean;
    large?: boolean;
    /** Requests "sent from outside the app" (folders, `arbor://` links), taken once. */
    openRequests?: OpenRequest[];
    /** README media: look like the real app (no "mock backend" badge). */
    media?: boolean;
  } = {},
) {
  const latency = options.latencyMs ?? 180;
  const openRequests = [...(options.openRequests ?? [])];
  const listeners = new Set<OpEventListener>();
  const aiTextListeners = new Set<(event: AiText) => void>();
  const terminals = createMockTerminals();
  const cancelled = new Set<string>();
  const now = Date.now();
  let remotes: RemoteInfo[] = [
    {
      name: "origin",
      fetchUrl: "https://example.com/demo/orchard.git",
      pushUrl: "https://example.com/demo/orchard.git",
    },
  ];
  const stashMessages = new Map<string, string>();
  let lastFetchSec: number | null = Math.floor(now / 1000) - 17 * 60;
  /** Demo project folders of the repository manager. */
  const demoFolders: Record<string, string> = {
    "aurora-web": "Aurora",
    "fern-ui": "Aurora",
    tidepool: "Aurora",
    "lumen-api": "Client work",
    "orbit-mobile": "Client work",
  };
  // Global git identity: unset, so the first-run screen asks for it.
  let identity: { name: string | null; email: string | null } = { name: null, email: null };
  let recent: RecentRepo[] = recentFixture.map(({ lastOpenedAgoMin, ...r }) => ({
    ...r,
    lastOpened: now - lastOpenedAgoMin * 60_000,
    folder: demoFolders[r.name] ?? null,
  }));

  // Workspace table: the state of each known repository, changed by fetch and pull.
  const nowSec = Math.floor(now / 1000);
  const summaries = new Map<string, RepoSummary>(
    (
      [
        ["aurora-web", "main", 2, 0, 3, 0, 17],
        ["fern-ui", "feature/popover", 0, 4, 0, 0, 3 * 24 * 60],
        ["lumen-api", "main", 0, 0, 0, 0, 55],
        ["orbit-mobile", null, 0, 0, 1, 1, null],
        ["tidepool", "release/2.1", 1, 2, 0, 0, 190],
        ["quartz-cli", "main", 0, 12, 0, 0, 9 * 24 * 60],
      ] as const
    ).map(([name, branch, ahead, behind, changes, conflicts, fetchedAgoMin]) => {
      const path = recent.find((r) => r.name === name)?.path ?? `/home/demo/code/${name}`;
      return [
        path,
        {
          path,
          exists: true,
          branch,
          detachedAt: branch ? null : "4f1c2ab",
          upstream: branch ? `origin/${branch}` : null,
          ahead,
          behind,
          changes,
          conflicts,
          lastFetch: fetchedAgoMin === null ? null : nowSec - fetchedAgoMin * 60,
          error: null,
        },
      ];
    }),
  );

  const emit = (opId: string, event: Parameters<OpEventListener>[0]["event"]) =>
    listeners.forEach((l) => l({ opId, event }));

  /** Streams `answer` word by word like a local model; returns an error when cancelled. */
  const streamAi = async (opId: string, label: string, answer: string) => {
    emit(opId, { kind: "start", label });
    for (const piece of answer.match(/\S+\s*/g) ?? []) {
      await delay(latency / 4);
      if (cancelled.delete(opId)) {
        emit(opId, { kind: "error", code: "cancelled", message: "operation cancelled" });
        return err("cancelled", "operation cancelled");
      }
      aiTextListeners.forEach((l) => l({ opId, text: piece }));
    }
    emit(opId, { kind: "done" });
    return null;
  };

  const fixRow = demoRefs.find((r) => r.short === "fix/empty-title")?.row ?? 1;
  let worktrees: Worktree[] = [
    {
      path: "/home/demo/code/aurora-web-hotfix",
      name: "aurora-web-hotfix",
      branch: "fix/empty-title",
      head: demoRows[fixRow]?.sha ?? null,
      isMain: false,
      isCurrent: false,
      locked: false,
      prunable: false,
      changes: 3,
    },
  ];
  // Three agent sessions at work, each in a worktree of its own.
  const agentNow = Date.now();
  const agentWorktree = (branch: string, changes: number): Worktree => ({
    path: `/home/demo/code/aurora-web-${branch.replace(/\//g, "-")}`,
    name: `aurora-web-${branch.replace(/\//g, "-")}`,
    branch,
    head: demoRows[graphFixture.headRow ?? 0]?.sha ?? null,
    isMain: false,
    isCurrent: false,
    locked: false,
    prunable: false,
    changes,
  });
  const agentSession = (
    id: number,
    branch: string,
    title: string,
    agent: string,
    issue: string | null,
    minutes: number,
  ): AgentSession => ({
    id,
    repo: "",
    worktree: agentWorktree(branch, 0).path,
    branch,
    base: "main",
    title,
    agent,
    issue,
    statusHooks: agent === "claude",
    created: agentNow - minutes * 60_000,
  });
  let agentCards: AgentCard[] = [
    {
      session: agentSession(
        3,
        "agent/offline-sync",
        "Keep tasks edited offline",
        "claude",
        "28",
        14,
      ),
      exists: true,
      changes: 6,
      ahead: 2,
      behind: 0,
      lastCommit: "feat(sync): queue edits made offline",
      lastCommitAt: agentNow - 4 * 60_000,
      status: { state: "working", at: agentNow - 8_000 },
    },
    {
      session: agentSession(
        2,
        "agent/due-reminders",
        "Remind me before a task is due",
        "claude",
        "33",
        41,
      ),
      exists: true,
      changes: 0,
      ahead: 3,
      behind: 1,
      lastCommit: "feat(tasks): notify one hour before the due date",
      lastCommitAt: agentNow - 12 * 60_000,
      status: { state: "waiting", at: agentNow - 95_000 },
    },
    {
      session: agentSession(1, "agent/csv-export", "Export tasks as CSV", "codex", "40", 130),
      exists: true,
      changes: 2,
      ahead: 1,
      behind: 2,
      lastCommit: "feat(export): download the task list as CSV",
      lastCommitAt: agentNow - 70 * 60_000,
      status: null,
    },
  ];
  worktrees.push(
    agentWorktree("agent/offline-sync", 6),
    agentWorktree("agent/due-reminders", 0),
    agentWorktree("agent/csv-export", 2),
  );
  let nextAgentId = 4;
  let submodules: Submodule[] = [
    {
      path: "vendor/icons",
      name: "icons",
      sha: "3f9c2a1d8e7b6c5a4f3e2d1c0b9a8f7e6d5c4b3a",
      state: "upToDate",
    },
    {
      path: "libs/tokens",
      name: "tokens",
      sha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
      state: "notInitialized",
    },
  ];

  const remember = (info: RepoInfo) => {
    const known = recent.find((r) => r.path === info.path);
    recent = recent.filter((r) => r.path !== info.path);
    recent.unshift({
      path: info.path,
      name: info.name,
      lastOpened: Date.now(),
      pinned: known?.pinned ?? false,
      exists: true,
      folder: known?.folder ?? null,
    });
  };

  // Linked worktree path -> its repository, learnt from listWorktrees / addWorktree.
  const worktreeParent = new Map<string, string>();
  const repoInfo = (path: string): RepoInfo => ({
    path,
    name: nameOf(path),
    headBranch: "main",
    isBare: false,
    worktreeOf: worktreeParent.get(path) ?? null,
  });
  let lfs: LfsStatus = {
    version: "3.7.1",
    ready: true,
    patterns: [{ pattern: "*.png", source: ".gitattributes" }],
    files: 4,
    missing: 2,
  };
  let flowCfg: FlowConfig | null = null;

  // Working tree of the demo repository.
  // Hosting accounts: one GitLab account connected; GitHub signs in through the device flow.
  let accounts: Account[] = [
    {
      id: 1,
      kind: "gitlab",
      host: "https://gitlab.com",
      login: "ada.lovegood",
      name: "Ada Lovegood",
      avatarUrl: null,
    },
    {
      id: 2,
      kind: "github",
      host: "https://github.com",
      login: "ada-lovegood",
      name: "Ada Lovegood",
      avatarUrl: null,
    },
  ];
  // Local clones the inbox points to, by repository.
  const inboxClones: Record<string, string> = {
    "demo/orchard": "/home/demo/code/aurora-web",
    "lumen/api": "/home/demo/code/lumen-api",
    "tidepool/tidepool": "/home/demo/code/tidepool",
  };
  const hours = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  let pulls: PullRequest[] = [
    {
      number: 42,
      state: "open",
      title: "Sync tasks across devices",
      url: "https://github.com/demo/orchard/pull/42",
      author: "ada-lovegood",
      draft: false,
      headBranch: "feature/sync",
      headFork: null,
      headSha: "42".repeat(20),
      baseBranch: "main",
      labels: [
        { name: "feature", color: "1d76db" },
        { name: "sync", color: "5319e7" },
      ],
      reviewers: [
        { name: "grace-h", state: "changesRequested" },
        { name: "linus-t", state: "requested" },
      ],
      checks: "failure",
      updatedAt: hours(2),
    },
    {
      number: 39,
      state: "open",
      title: "Tag filter in the sidebar",
      url: "https://github.com/demo/orchard/pull/39",
      author: "grace-h",
      draft: false,
      headBranch: "feature/tags",
      headFork: null,
      headSha: "39".repeat(20),
      baseBranch: "main",
      labels: [{ name: "ui", color: "fbca04" }],
      reviewers: [{ name: "ada-lovegood", state: "approved" }],
      checks: "success",
      updatedAt: hours(20),
    },
    {
      number: 37,
      state: "open",
      title: "Release 0.3 notes",
      url: "https://github.com/demo/orchard/pull/37",
      author: "ada-lovegood",
      draft: true,
      headBranch: "release/0.3",
      headFork: null,
      headSha: "37".repeat(20),
      baseBranch: "main",
      labels: [],
      reviewers: [],
      checks: "pending",
      updatedAt: hours(50),
    },
    {
      number: 35,
      state: "open",
      title: "Fix typo in the README",
      url: "https://github.com/demo/orchard/pull/35",
      author: "first-timer",
      draft: false,
      headBranch: "patch-1",
      headFork: "first-timer/orchard",
      headSha: "35".repeat(20),
      baseBranch: "main",
      labels: [{ name: "docs", color: "0e8a16" }],
      reviewers: [],
      checks: null,
      updatedAt: hours(120),
    },
    {
      number: 44,
      state: "open",
      title: "Due date reminders over sync",
      url: "https://github.com/demo/orchard/pull/44",
      author: "grace-h",
      draft: false,
      headBranch: "feature/due-dates",
      headFork: null,
      headSha: "44".repeat(20),
      // Stacked on #42.
      baseBranch: "feature/sync",
      labels: [{ name: "feature", color: "1d76db" }],
      reviewers: [{ name: "ada-lovegood", state: "requested" }],
      checks: "success",
      updatedAt: hours(6),
    },
    {
      number: 46,
      state: "open",
      title: "Offline mode",
      url: "https://github.com/demo/orchard/pull/46",
      author: "ada-lovegood",
      draft: false,
      headBranch: "experiment/offline",
      headFork: null,
      headSha: "46".repeat(20),
      // Stacked on #31, which has been squash-merged since.
      baseBranch: "fix/empty-title",
      labels: [],
      reviewers: [],
      checks: "pending",
      updatedAt: hours(28),
    },
    {
      number: 31,
      state: "merged",
      title: "Allow an empty commit title",
      url: "https://github.com/demo/orchard/pull/31",
      author: "ada-lovegood",
      draft: false,
      headBranch: "fix/empty-title",
      headFork: null,
      headSha: "31".repeat(20),
      baseBranch: "main",
      labels: [],
      reviewers: [],
      checks: null,
      updatedAt: hours(30),
    },
  ];
  const restacked = new Set<string>();
  let issues: Issue[] = [
    {
      key: "28",
      title: "Tasks edited offline are lost",
      url: "https://github.com/demo/orchard/issues/28",
      state: "open",
      author: "grace-h",
      assignees: ["ada-lovegood"],
      labels: [{ name: "bug", color: "d73a4a" }],
      comments: 4,
      updatedAt: hours(3),
    },
    {
      key: "33",
      title: "Remind me before a task is due",
      url: "https://github.com/demo/orchard/issues/33",
      state: "open",
      author: "linus-t",
      assignees: [],
      labels: [{ name: "feature", color: "1d76db" }],
      comments: 1,
      updatedAt: hours(26),
    },
    {
      key: "36",
      title: "Keyboard shortcut to add a task",
      url: "https://github.com/demo/orchard/issues/36",
      state: "open",
      author: "first-timer",
      assignees: [],
      labels: [{ name: "good first issue", color: "7057ff" }],
      comments: 0,
      updatedAt: hours(70),
    },
    {
      key: "40",
      title: "Export tasks as CSV",
      url: "https://github.com/demo/orchard/issues/40",
      state: "open",
      author: "ada-lovegood",
      assignees: ["grace-h"],
      labels: [],
      comments: 2,
      updatedAt: hours(140),
    },
  ];
  const issueLinks = new Map<string, string>([["feature/sync", "28"]]);
  // Jira: projects of a connected Jira account, the one chosen for the demo repository.
  const jiraProjects = [
    { key: "ORC", name: "Orchard" },
    { key: "WEB", name: "Orchard website" },
  ];
  let jiraLink: { site: string; project: string } | null = null;
  const jiraIssue = (n: number, title: string, assignee: string | null, h: number): Issue => ({
    key: `ORC-${n}`,
    title,
    url: `https://orchard.atlassian.net/browse/ORC-${n}`,
    state: "open",
    author: "Grace Hopper",
    assignees: assignee ? [assignee] : [],
    labels: [],
    comments: n % 3,
    updatedAt: hours(h),
  });
  let jiraIssues: Issue[] = [
    jiraIssue(21, "Conflict banner hides the sync status", "Ada Lovegood", 2),
    jiraIssue(19, "Recurring tasks", null, 20),
    jiraIssue(17, "Onboarding checklist", "Linus T", 50),
  ];
  const pullComments = new Map<number, PullComment[]>([
    [
      42,
      [
        {
          author: "linus-t",
          body: "Does this survive a device going offline for a week?",
          date: hours(26),
          review: null,
        },
        {
          author: "ada-lovegood",
          body: "Yes: changes queue up and replay in order, see the new test.",
          date: hours(25),
          review: null,
        },
        {
          author: "grace-h",
          body: "Conflicts on the same task need a rule before this goes in.",
          date: hours(4),
          review: "changesRequested",
        },
      ],
    ],
  ]);
  const deviceFlows = new Map<number, { kind: ProviderKind; host: string; polls: number }>();
  const okOf = <T>(r: { status: "ok"; data: T } | { status: "error"; error: unknown }) =>
    r.status === "ok" ? r.data : null;
  const hostOf = (kind: ProviderKind, host: string | null) =>
    (host?.trim().replace(/\/+$/, "") || null) ??
    {
      github: "https://github.com",
      gitlab: "https://gitlab.com",
      bitbucket: "https://bitbucket.org",
      azureDevops: "https://dev.azure.com",
      gitea: "",
      jira: "",
    }[kind];
  const addAccount = (a: Omit<Account, "id">) => {
    const existing = accounts.find(
      (x) => x.kind === a.kind && x.host === a.host && x.login === a.login,
    );
    const account = { ...a, id: existing?.id ?? Math.max(0, ...accounts.map((x) => x.id)) + 1 };
    accounts = [...accounts.filter((x) => x.id !== account.id), account];
    return account;
  };
  let profiles: Profile[] = [
    {
      id: 1,
      name: "Work",
      gitName: "Ada Lovegood",
      gitEmail: "ada@orchard.example",
      signingKey: null,
    },
    {
      id: 2,
      name: "Personal",
      gitName: "Ada L.",
      gitEmail: "ada@home.example",
      signingKey: "~/.ssh/id_ed25519.pub",
    },
  ];
  let activeProfile: number | null = null;
  const profilesState = () => ({
    profiles: [...profiles].sort((a, b) => a.name.localeCompare(b.name)),
    active: activeProfile,
  });
  let signing: SigningConfig = { format: "ssh", key: null, signCommits: false };
  const wt: { staged: FileChange[]; unstaged: FileChange[] } = {
    staged: [{ path: "src/theme.ts", oldPath: null, status: "added" }],
    unstaged: [
      { path: "src/tasks.ts", oldPath: null, status: "modified" },
      { path: "src/app.ts", oldPath: null, status: "modified" },
      { path: "docs/old-usage.md", oldPath: null, status: "deleted" },
      { path: "notes.txt", oldPath: null, status: "untracked" },
      { path: "assets/logo.png", oldPath: null, status: "modified" },
    ],
  };
  const move = (from: FileChange[], to: FileChange[], paths: string[] | null) => {
    const moving = from.filter((f) => paths === null || paths.includes(f.path));
    const rest = from.filter((f) => !moving.includes(f));
    for (const f of moving) {
      const status = f.status === "untracked" ? "added" : f.status;
      const target = to.find((x) => x.path === f.path);
      if (!target)
        to.push({ ...f, status: to === wt.unstaged && status === "added" ? "untracked" : status });
    }
    return rest;
  };
  const status = (): WorkingStatus => ({
    head: demoRows[graphFixture.headRow ?? 0]?.sha ?? null,
    branch: graphFixture.headBranch,
    upstream: "origin/main",
    ahead: 2,
    behind: 0,
    staged: [...wt.staged],
    unstaged: [...wt.unstaged],
    conflicted: (paused?.conflicts ?? []).map((path) => ({
      path,
      oldPath: null,
      status: "conflicted" as const,
    })),
  });
  // Merge / rebase / cherry-pick / revert. Targets whose name mentions "sync" or "redesign"
  // conflict, like the "conflicts" fixture; staging a conflicted file marks it resolved.
  let paused: PausedState | null = null;
  const conflictsWith = (target: string) =>
    /sync|redesign/.test(target) ? ["src/sync/queue.ts", "src/app.ts"] : [];
  const outcome = (status: OpStatus, label: string, conflicts: string[] = []): OpOutcome => ({
    status,
    label,
    branch: graphFixture.headBranch,
    before: demoRows[0]?.sha ?? "",
    after: demoRows[0]?.sha ?? "",
    conflicts,
  });
  const startOp = async (op: PausedOp, label: string, target: string) => {
    await delay(latency);
    if (paused) return err("invalid_input", "invalid input: another operation is in progress");
    const conflicts = conflictsWith(target);
    if (conflicts.length) {
      paused = { op, conflicts, canSkip: op.kind !== "merge" };
      return ok(outcome("paused", label, conflicts));
    }
    journaled("branchMoved", label.replace("{branch}", graphFixture.headBranch));
    return ok(outcome("done", label));
  };
  const filesFor = (sha: string): CommitFile[] => {
    const n = (parseInt(sha.slice(0, 4), 16) % 4) + 1;
    const names = ["src/app.ts", "src/tasks.ts", "src/storage.ts", "README.md", "docs/usage.md"];
    return Array.from({ length: n }, (_, i) => ({
      path: names[(parseInt(sha.slice(4 + i, 6 + i), 16) + i) % names.length] ?? "file.txt",
      oldPath: null,
      status: i === 0 ? "modified" : i === 3 ? "added" : "modified",
      additions: (parseInt(sha.slice(8 + i, 10 + i), 16) % 40) + 1,
      deletions: parseInt(sha.slice(12 + i, 14 + i), 16) % 12,
      binary: false,
    }));
  };

  /** Simulates a network operation with progress events and cancellation. */
  const simulateOp = async (opId: string, label: string, phases: string[]) => {
    emit(opId, { kind: "start", label });
    for (const phase of phases) {
      for (let p = 0; p <= 100; p += 25) {
        await delay(latency / 5);
        if (cancelled.delete(opId)) {
          emit(opId, { kind: "error", code: "cancelled", message: "operation cancelled" });
          return err("cancelled", "operation cancelled");
        }
        emit(opId, { kind: "progress", phase, percent: p, line: `${phase}: ${p}%` });
      }
    }
    emit(opId, { kind: "done" });
    return ok(null);
  };
  const quick = async () => {
    await delay(latency / 2);
    return ok(null);
  };

  // Restore points of the demo repository (Repository > Restore points).
  const week = 7 * 24 * 3600;
  const point = (
    short: string,
    agoSec: number,
    kind: RestorePoint["kind"],
    rest: Partial<RestorePoint> = {},
  ): RestorePoint => {
    const createdAt = nowSec - agoSec;
    return {
      name: `refs/arbor/backup/${short}-${createdAt}`,
      kind,
      label: "",
      createdAt,
      expiresAt: createdAt + week,
      sha: demoRows[Math.min(demoRows.length - 1, agoSec % 40)]?.sha ?? "",
      summary: "",
      files: [],
      ...rest,
    };
  };
  let restorePoints: RestorePoint[] = [
    point("reset", 25 * 60, "reset", {
      summary: "reset",
      files: ["src/sync/queue.ts", "src/sync/retry.ts"],
    }),
    point("discard", 3 * 3600, "discard", {
      summary: "discard src/tasks.ts, src/ui/TaskList.tsx",
      files: ["src/tasks.ts", "src/ui/TaskList.tsx"],
    }),
    point("discard-lines", 26 * 3600, "lines"),
    point("branch-experiment-offline-cache", 2 * 24 * 3600, "branch", {
      label: "experiment-offline-cache",
      summary: "Cache task lists for offline use",
    }),
    point("rebase", 4 * 24 * 3600, "operation", {
      label: "rebase",
      summary: "Retry failed uploads",
    }),
    point("stash", 6 * 24 * 3600 + 3600, "stash", {
      summary: "On main: try a denser sidebar",
      files: ["src/ui/Sidebar.tsx", "src/ui/theme.css"],
    }),
  ];
  const findPoint = (name: string) => restorePoints.find((p) => p.name === name);

  // Journal of the demo session: what undo / redo would revert.
  const journal: { undo: EntrySummary[]; redo: EntrySummary[] } = { undo: [], redo: [] };
  const journaled = (kind: string, detail = "") => {
    journal.undo.push({ kind, detail });
    journal.redo = [];
  };
  // Journal entries [0, published) were pushed: undoing such a commit rewrites published history.
  let published = 0;

  const commands: Commands = {
    async gitInfo() {
      await delay(latency / 3);
      return options.gitMissing
        ? { version: null, minimum: "2.40.0", supported: false, program: "git" }
        : { version: "2.52.0", minimum: "2.40.0", supported: true, program: "git" };
    },
    async listRecentRepos() {
      await delay(latency);
      const sorted = [...recent].sort(
        (a, b) => Number(b.pinned) - Number(a.pinned) || b.lastOpened - a.lastOpened,
      );
      return ok(sorted);
    },
    async removeRecentRepo(path) {
      const before = recent.length;
      recent = recent.filter((r) => r.path !== path);
      return ok(recent.length < before);
    },
    async scanForRepositories(path, folder) {
      await delay(latency * 2);
      const names = ["atlas", "beacon", "cinder"];
      let added = 0;
      for (const name of names) {
        const repoPath = `${path}/${name}`;
        if (recent.some((r) => r.path === repoPath)) continue;
        recent.push({ path: repoPath, name, lastOpened: 0, pinned: false, exists: true, folder });
        added++;
      }
      return ok({ found: names.length, added });
    },
    async snapOverlay() {
      // No window to snap in the browser.
    },
    async repoSummaries(paths) {
      await delay(latency);
      return ok(
        paths.map(
          (path) =>
            summaries.get(path) ?? {
              path,
              exists: recent.find((r) => r.path === path)?.exists ?? true,
              branch: "main",
              detachedAt: null,
              upstream: "origin/main",
              ahead: 0,
              behind: 0,
              changes: 0,
              conflicts: 0,
              lastFetch: nowSec,
              error: null,
            },
        ),
      );
    },
    async setRecentRepoFolder(path, folder) {
      recent = recent.map((r) => (r.path === path ? { ...r, folder } : r));
      return ok(null);
    },
    async renameProjectFolder(from, to) {
      recent = recent.map((r) => (r.folder === from ? { ...r, folder: to } : r));
      return ok(null);
    },
    async setRecentRepoPinned(path, pinned) {
      recent = recent.map((r) => (r.path === path ? { ...r, pinned } : r));
      return ok(null);
    },
    async globalIdentity() {
      await delay(latency);
      return ok({ ...identity });
    },
    // A newer version is always on offer, so the update flow can be seen in the browser.
    async takeOpenRequests() {
      return openRequests.splice(0);
    },
    async updatesAvailable() {
      return true;
    },
    async checkForUpdate() {
      await delay(latency);
      return ok({
        current: "0.1.0",
        available: {
          version: "0.2.0",
          date: "2026-12-16T09:00:00Z",
          notes:
            "- Native application menu\n- Shortcuts that follow each OS\n- Faster graph on large histories",
        },
      });
    },
    async installUpdate(opId) {
      emit(opId, { kind: "start", label: "update to 0.2.0" });
      for (let p = 0; p <= 100; p += 25) {
        await delay(latency / 4);
        emit(opId, { kind: "progress", phase: "download", percent: p, line: "" });
      }
      emit(opId, { kind: "done" });
      return ok(null);
    },
    async removeIndexLock() {
      await delay(latency / 2);
      return ok(false);
    },
    async trustDirectory() {
      await delay(latency / 2);
      return ok(null);
    },
    async setGlobalIdentity(name, email) {
      await delay(latency);
      if (!name.trim() || !/^[^<>\s]+@[^<>\s]+$/.test(email.trim()))
        return err(
          "invalid_input",
          "invalid input: a git identity needs a name and an email address",
        );
      identity = { name: name.trim(), email: email.trim() };
      return ok({ ...identity });
    },
    async openDemoRepository() {
      await delay(latency * 4);
      const info = repoInfo("/home/demo/.local/share/arbor/orchard-demo");
      remember(info);
      return ok(info);
    },
    async openRepository(path) {
      await delay(latency);
      const known = recent.find((r) => r.path === path);
      if (known && !known.exists) return err("path_not_found", `path does not exist: ${path}`);
      if (/not-a-repo/.test(path)) return err("not_a_repository", `not a git repository: ${path}`);
      const info = repoInfo(path);
      remember(info);
      return ok(info);
    },
    async initRepository(request) {
      await delay(latency);
      const info = { ...repoInfo(request.path), headBranch: request.initialBranch ?? "main" };
      remember(info);
      return ok(info);
    },
    async cloneDestinationFree(path) {
      // The demo workspace already holds the repositories it lists.
      return ok(!recent.some((r) => r.path === path));
    },
    async cloneRepository(request) {
      const { opId } = request;
      emit(opId, { kind: "start", label: `clone ${request.url}` });
      const phases = [
        "Counting objects",
        "Compressing objects",
        "Receiving objects",
        "Resolving deltas",
      ];
      for (const phase of phases) {
        for (let p = 0; p <= 100; p += 20) {
          await delay(latency / 4);
          if (cancelled.delete(opId)) {
            emit(opId, { kind: "error", code: "cancelled", message: "operation cancelled" });
            return err("cancelled", "operation cancelled");
          }
          emit(opId, { kind: "progress", phase, percent: p, line: `${phase}: ${p}%` });
        }
      }
      const info = repoInfo(request.destination);
      remember(info);
      emit(opId, { kind: "done" });
      return ok(info);
    },
    async cancelOperation(opId) {
      cancelled.add(opId);
      return true;
    },
    async loadGraph(_path, _pinned, hidden, solo) {
      await delay(latency);
      // The mock only flags refs; it does not re-walk the history like the backend.
      const isHidden = (r: GraphRef) =>
        !r.isHead &&
        (hidden.some((h) => h === r.name || (h.endsWith("/") && r.name.startsWith(h))) ||
          (r.kind === "stash" && hidden.includes("refs/stash")) ||
          (solo.length > 0 &&
            (r.kind === "local" || r.kind === "remote") &&
            !solo.includes(r.name)));
      if (options.large) {
        return ok({
          total: LARGE_TOTAL,
          maxLanes: 2,
          headRow: 0,
          headBranch: "main",
          refs: [
            {
              name: "refs/heads/main",
              short: "main",
              kind: "local",
              row: 0,
              isHead: true,
              remote: null,
              message: null,
              hidden: false,
            },
          ],
          elapsedMs: 120,
        });
      }
      return ok({
        total: demoRows.length,
        maxLanes: graphFixture.maxLanes,
        headRow: graphFixture.headRow,
        headBranch: graphFixture.headBranch,
        refs: [...demoRefs, ...createdBranches]
          .filter((r) => !deletedBranches.has(r.short) || r.kind !== "local")
          .map((r) => ({
            ...r,
            message:
              r.kind === "stash" && stashMessages.has(r.short)
                ? (stashMessages.get(r.short) ?? r.message)
                : r.message,
            hidden: isHidden(r),
          })),
        elapsedMs: 4,
      });
    },
    async graphRows(_path, start, count) {
      await delay(latency / 4);
      if (options.large) {
        const end = Math.min(LARGE_TOTAL, start + count);
        const nowSec = Math.floor(now / 1000);
        return ok(
          Array.from({ length: Math.max(0, end - start) }, (_, j) => largeRow(start + j, nowSec)),
        );
      }
      const newest = demoRows[0]?.authorTime ?? 0;
      const shift = Math.floor(now / 1000) - 7 * 60 - newest;
      return ok(
        demoRows
          .slice(start, start + count)
          .map((r) => ({ ...r, authorTime: r.authorTime + shift })),
      );
    },
    async workingStatus() {
      await delay(latency / 4);
      return ok(status());
    },
    async aiHostScope(url: string) {
      return mockHostScope(url);
    },
    async aiStatus(provider) {
      await delay(latency * 2);
      const scope = mockHostScope(provider.url);
      if (scope === "invalid") return err("invalid_input", `not an http(s) URL: ${provider.url}`);
      if (scope === "public")
        return err(
          "host_not_local",
          `${new URL(provider.url).hostname} is not a local or private address`,
        );
      // Only the default ports answer, so a typo shows the "not running" state.
      const port = new URL(provider.url).port;
      if (port !== "11434" && port !== "1234") return err("http_failed", "connection refused");
      const source = provider.kind === "ollama" ? mockOllama : mockOpenAi;
      return ok<AiStatus>({ ...source, models: [...source.models] });
    },
    async aiPullModel(opId, provider, model) {
      emit(opId, { kind: "start", label: `pull ${model}` });
      if (provider.kind !== "ollama") {
        emit(opId, { kind: "error", code: "invalid_input", message: "only Ollama" });
        return err("invalid_input", "only Ollama can download models");
      }
      const total = MOCK_SUGGESTIONS.find((m) => m.name === model)?.download ?? 2e9;
      emit(opId, { kind: "progress", phase: "pulling manifest", percent: null, line: "" });
      for (let p = 0; p <= 100; p += 5) {
        await delay(latency / 3);
        if (cancelled.delete(opId)) {
          emit(opId, { kind: "error", code: "cancelled", message: "operation cancelled" });
          return err("cancelled", "operation cancelled");
        }
        const done = (total * p) / 100;
        emit(opId, {
          kind: "progress",
          phase: "pulling 6a0746a1ec1a",
          percent: p,
          line: `${(done / 1e9).toFixed(1)} / ${(total / 1e9).toFixed(1)} GB`,
        });
      }
      if (!mockOllama.models.some((m) => m.name === model)) {
        mockOllama.models.push({ name: model, size: total, parameterSize: null, family: null });
        mockOllama.models.sort((a, b) => a.name.localeCompare(b.name));
      }
      emit(opId, { kind: "done" });
      return ok(null);
    },
    async aiLatency(opId, _provider, model) {
      emit(opId, { kind: "start", label: `test ${model}` });
      await delay(latency * 6);
      if (cancelled.delete(opId)) {
        emit(opId, { kind: "error", code: "cancelled", message: "operation cancelled" });
        return err("cancelled", "operation cancelled");
      }
      emit(opId, { kind: "done" });
      return ok({ firstTokenMs: 640, totalMs: 910, tokensPerSecond: 38.5 });
    },
    async aiCommitMessage(opId, _path, _provider, model, amend) {
      const files = status().staged.map((f) => f.path);
      if (files.length === 0 && !amend)
        return err("invalid_input", "invalid input: nothing is staged");
      const name = (files[0] ?? "README.md").split("/").pop() ?? "";
      const summary =
        files.length > 1 ? `feat(ui): update ${files.length} files` : `fix(ui): tidy ${name}`;
      const description = `Generated by ${model} from the staged changes.`;
      const streamed = await streamAi(opId, "write commit message", `${summary}\n\n${description}`);
      if (streamed) return streamed;
      const omitted = files
        .filter((f) => /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|Cargo\.lock)$/.test(f))
        .map((path) => ({ path, reason: "lockfile" as const }));
      return ok({ summary, description, omitted, truncated: [] });
    },
    async composeChanges() {
      await delay(latency / 2);
      const units = composeUnits().filter((u) =>
        [...wt.staged, ...wt.unstaged].some((f) => f.path === u.path),
      );
      return ok({ units, fingerprint: units.map((u) => u.id).join(",") });
    },
    async aiCompose(opId, _path, _provider, _model, fingerprint) {
      const present = new Set(fingerprint.split(",").filter(Boolean).map(Number));
      const plan: ComposedCommit[] = [
        {
          summary: "feat(tasks): add due dates",
          description: "Tasks get an optional due date, shown next to their title.",
          units: [0, 3],
        },
        { summary: "fix(tasks): reject empty titles", description: "", units: [1] },
        {
          summary: "feat(theme): remember the chosen theme",
          description: "",
          units: [5, 4],
        },
        { summary: "docs: remove the old usage guide", description: "", units: [6] },
      ]
        .map((c) => ({ ...c, units: c.units.filter((u) => present.has(u)) }))
        .filter((c) => c.units.length > 0);
      const streamed = await streamAi(opId, "propose commits", JSON.stringify({ commits: plan }));
      if (streamed) return streamed;
      if (plan.length === 0) return err("http", "the model did not answer with a plan");
      return ok(plan);
    },
    async composeCommits(_path, fingerprint, plan) {
      await delay(latency);
      const units = composeUnits();
      const listed = fingerprint.split(",").filter(Boolean).map(Number);
      const used = plan.flatMap((c) => c.units);
      if (plan.some((c) => c.units.length > 0 && !c.summary.trim()))
        return err("invalid_input", "a commit of the plan has no summary");
      if (used.some((u) => !listed.includes(u)) || new Set(used).size !== used.length)
        return err("invalid_input", "invalid unit in the plan");
      const commits = plan.filter((c) => c.units.length > 0);
      if (commits.length === 0) return err("invalid_input", "the plan has no commit with changes");
      // A file leaves the changes once every one of its units is committed.
      const done = (path: string) =>
        units
          .filter((u) => u.path === path && listed.includes(u.id))
          .every((u) => used.includes(u.id));
      wt.unstaged = [...wt.staged, ...wt.unstaged]
        .filter((f) => !done(f.path))
        .map((f) => ({ ...f, status: f.status === "added" ? "untracked" : f.status }));
      wt.staged = [];
      journaled("composed", String(commits.length));
      return ok({
        before: demoRows[0]?.sha ?? "",
        after: "c".repeat(40),
        commits: commits.map((_, i) => String(i + 1).repeat(40)),
        backup: "b".repeat(40),
      });
    },
    async aiWrite(opId, _path, _provider, _model, request) {
      const answers: Record<
        Exclude<AiRequest["kind"], "conflictHunk">,
        [string, string, string]
      > = {
        stashMessage: ["write stash message", "Rework task filters and theme", ""],
        explainCommit: [
          "explain changes",
          "",
          `This commit makes the change described in its message and keeps the rest untouched.\n\n- Updates the code it names\n- Adjusts the matching tests`,
        ],
        explainRange: [
          "explain changes",
          "",
          `Together these commits move the feature forward in small steps.\n\n- Each commit changes one area\n- No public behaviour is removed`,
        ],
        pullRequest: [
          "write pull request",
          "Add due dates to tasks",
          "Tasks can now have a due date, shown in the list and sortable.\n\n- New date picker in the task editor\n- Sort by due date\n\n**How to test:** add a task with a due date and sort the list.",
        ],
      };
      if (request.kind === "conflictHunk") {
        const name = request.path.split("/").pop() ?? request.path;
        const conflicts = conflictRegions(name).filter((r) => r.kind === "conflict");
        const region = conflicts[request.index];
        if (!region) return err("invalid_input", `no conflict ${request.index + 1}`);
        // The first conflict gets a real merge of both intents; the others keep both sides.
        const merged =
          request.index === 0
            ? [
                "  const queue = new SyncQueue(tasks, { retries: 3 });",
                "  queue.onError(retryLater);",
              ]
            : [...region.ours, ...region.theirs.filter((l) => !region.ours.includes(l))];
        const streamed = await streamAi(opId, "suggest conflict resolution", merged.join("\n"));
        if (streamed) return streamed;
        return ok({ title: "", text: merged.join("\n"), omitted: [], truncated: [] });
      }
      const [label, title, text] = answers[request.kind];
      const streamed = await streamAi(
        opId,
        label,
        title && text ? `${title}\n\n${text}` : title || text,
      );
      if (streamed) return streamed;
      return ok({ title, text, omitted: [], truncated: [] });
    },
    async aiSuggestions() {
      return { memory: 16 * 1024 ** 3 * 0.98, models: MOCK_SUGGESTIONS };
    },
    async teamActivity() {
      await delay(latency);
      const s = status();
      const mine = [...new Set([...s.staged, ...s.unstaged].map((f) => f.path))].sort();
      const branch = (
        name: string,
        commits: number,
        ago: number,
        files: string[],
        coAuthors: string[] = [],
        own = false,
      ) => ({
        name,
        commits,
        updated: nowSec - ago,
        files,
        fileCount: files.length,
        overlaps: own ? [] : files.filter((f) => mine.includes(f)),
        coAuthors,
      });
      const member = (name: string, isMe: boolean, branches: ReturnType<typeof branch>[]) => ({
        name,
        email: `${name.split(" ")[0]?.toLowerCase()}@example.invalid`,
        isMe,
        lastActive: Math.max(...branches.map((b) => b.updated)),
        branches,
      });
      return ok({
        base: "origin/main",
        myFiles: mine,
        members: [
          member("Ada Lovegood", true, [
            branch("origin/feature/sync", 4, 3_600, ["src/sync.ts", "src/tasks.ts"], [], true),
          ]),
          member("Brook Ito", false, [
            branch("origin/feature/tags", 3, 2 * 3_600, [
              "src/tags.ts",
              "src/tasks.ts",
              "src/ui/TagPill.tsx",
            ]),
          ]),
          member("Dana Okafor", false, [
            branch(
              "origin/fix/due-date-timezone",
              2,
              26 * 3_600,
              ["src/app.ts", "src/dates.ts"],
              ["Emil Strand"],
            ),
            branch("origin/feature/reminders", 5, 4 * 86_400, [
              "src/reminders.ts",
              "src/notify.ts",
            ]),
          ]),
          member("Cyrus Vale", false, [
            branch("origin/release/0.3", 1, 9 * 86_400, ["CHANGELOG.md", "package.json"]),
          ]),
        ],
      });
    },
    async stagePaths(_path, paths) {
      if (paused) paused.conflicts = paused.conflicts.filter((c) => !paths.includes(c));
      wt.unstaged = move(wt.unstaged, wt.staged, paths);
      return ok(null);
    },
    async stageAll() {
      if (paused) paused.conflicts = [];
      wt.unstaged = move(wt.unstaged, wt.staged, null);
      return ok(null);
    },
    async unstagePaths(_path, paths) {
      wt.staged = move(wt.staged, wt.unstaged, paths);
      return ok(null);
    },
    async unstageAll() {
      wt.staged = move(wt.staged, wt.unstaged, null);
      return ok(null);
    },
    async discardPaths(_path, paths) {
      wt.unstaged = wt.unstaged.filter((f) => !paths.includes(f.path));
      return ok([`refs/arbor/backup/discard-${Math.floor(Date.now() / 1000)}`]);
    },
    async hostingProviders() {
      const kinds = ["github", "gitlab", "bitbucket", "azureDevops", "gitea", "jira"] as const;
      return kinds.map((kind) => ({
        kind,
        defaultHost: hostOf(kind, null) || null,
        selfHosted: kind === "github" || kind === "gitlab" || kind === "gitea" || kind === "jira",
        deviceFlow: kind === "github" || kind === "gitlab",
        builtinClientId: kind === "github",
        tokenNeedsLogin: kind === "bitbucket" || kind === "jira",
        hostsCode: kind !== "jira",
      }));
    },
    async hostingTokenUrl(kind, host) {
      const h = hostOf(kind, host);
      if (!h) return err("invalid_input", "this provider needs the address of its server");
      return ok(`${h}/settings/tokens`);
    },
    async hostingAccounts() {
      await delay(latency / 3);
      return ok([...accounts].sort((a, b) => a.kind.localeCompare(b.kind)));
    },
    async hostingSignInToken(kind, host, login, token) {
      await delay(latency);
      let h = hostOf(kind, host);
      if (!h) return err("invalid_input", "this provider needs the address of its server");
      if (kind === "jira") h = /^https:\/\/[^/]+/.exec(h)?.[0] ?? h;
      if (!token.trim() || /\s/.test(token.trim()))
        return err("invalid_input", "the token is empty or malformed");
      if ((kind === "bitbucket" || kind === "jira") && !login?.trim())
        return err("invalid_input", "this provider needs your user name with the token");
      // In the demo, tokens starting with "bad" are refused by the provider.
      if (token.startsWith("bad")) return err("auth_failed", "the provider refused this token");
      return ok(
        addAccount({
          kind,
          host: h,
          login: login?.trim() || "ada-lovegood",
          name: "Ada Lovegood",
          avatarUrl: null,
        }),
      );
    },
    async hostingDeviceStart(kind, host, clientId) {
      await delay(latency);
      const h = hostOf(kind, host);
      if (!h) return err("invalid_input", "this provider needs the address of its server");
      if (kind !== "github" && kind !== "gitlab")
        return err("invalid_input", "this provider has no browser sign-in");
      if (!(kind === "github" && h === "https://github.com") && !clientId?.trim())
        return err("invalid_input", "browser sign-in needs the client id of an OAuth application");
      const flowId = deviceFlows.size + 1 + Math.floor(Math.random() * 1000);
      deviceFlows.set(flowId, { kind, host: h, polls: 0 });
      return ok({
        flowId,
        userCode: "WDJB-MJHT",
        verificationUri: `${h}/login/device`,
        interval: 2,
        expiresIn: 900,
      });
    },
    async hostingDevicePoll(flowId) {
      await delay(latency / 3);
      const flow = deviceFlows.get(flowId);
      if (!flow) return err("invalid_input", "unknown sign-in");
      // The demo user approves after three polls.
      if (++flow.polls < 3) return ok({ status: "pending" as const });
      deviceFlows.delete(flowId);
      const account = addAccount({
        kind: flow.kind,
        host: flow.host,
        login: "ada-lovegood",
        name: "Ada Lovegood",
        avatarUrl: null,
      });
      return ok({ status: "done" as const, account });
    },
    async hostingDeviceCancel(flowId) {
      deviceFlows.delete(flowId);
    },
    async hostingRepos(id) {
      await delay(latency * 2);
      const a = accounts.find((x) => x.id === id);
      if (!a) return err("invalid_input", "invalid input: unknown account");
      if (a.kind === "jira")
        return err(
          "invalid_input",
          "invalid input: this account tracks issues and has no repositories",
        );
      const web = a.host.replace(/^https?:\/\//, "");
      const names: [string, string | null, boolean, boolean, number][] = [
        ["arbor-docs", "User guide and screenshots", false, false, 1],
        ["dotfiles", null, true, false, 3],
        ["design-tokens", "Colors, spacing and type scale", false, false, 6],
        ["payments-api", "Internal billing service", true, false, 9],
        ["libgit2-playground", "Experiments", false, true, 20],
        ["website", "Landing page", false, false, 41],
      ];
      return ok(
        names.map(([name, description, priv, fork, days]) => {
          const full = `${a.login}/${name}`;
          return {
            fullName: full,
            description,
            private: priv,
            fork,
            cloneHttps: `${a.host}/${full}.git`,
            cloneSsh: `git@${web}:${full}.git`,
            updatedAt: new Date(Date.now() - days * 86_400_000).toISOString(),
          };
        }),
      );
    },
    async hostingAddSshKey(id, keyPath, title) {
      await delay(latency * 2);
      if (!accounts.some((x) => x.id === id))
        return err("invalid_input", "invalid input: unknown account");
      if (!title.trim()) return err("invalid_input", "invalid input: the key needs a short name");
      if (keyPath.includes("used"))
        return err(
          "invalid_input",
          "invalid input: this key is already on an account of this provider",
        );
      return ok(null);
    },
    async inbox() {
      await delay(latency * 3);
      const item = (
        a: Account,
        kind: InboxItem["kind"],
        group: InboxItem["group"],
        repo: string,
        key: string,
        title: string,
        extra: Partial<InboxItem> = {},
      ): InboxItem => {
        const host = a.host.replace(/^https?:\/\//, "");
        const jira = a.kind === "jira";
        const local = jira ? null : (inboxClones[repo] ?? null);
        return {
          id: jira ? `jira:${host}/${key}` : `${a.kind}:${host}/${repo}#${key}`,
          kind,
          group,
          accountId: a.id,
          provider: a.kind,
          repo,
          key,
          title,
          url: jira
            ? `${a.host}/browse/${key}`
            : `${a.host}/${repo}/${a.kind === "gitlab" ? "-/" : ""}${kind === "pull" ? (a.kind === "gitlab" ? "merge_requests" : "pull") : "issues"}/${key}`,
          author: "grace-h",
          draft: false,
          checks: null,
          comments: 0,
          updatedAt: hours(Number(key.replace(/\D/g, "")) % 50),
          localPath: local,
          localRemote: local ? "origin" : null,
          ...extra,
        };
      };
      const items: InboxItem[] = [];
      for (const a of accounts) {
        if (a.kind === "github") {
          items.push(
            item(a, "pull", "needsReview", "demo/orchard", "44", "Due date reminders over sync", {
              checks: "success",
              comments: 3,
            }),
            item(
              a,
              "pull",
              "needsReview",
              "lumen/api",
              "318",
              "Rate-limit the token refresh endpoint",
              { checks: "pending", author: "linus-p" },
            ),
            item(
              a,
              "pull",
              "changesRequested",
              "tidepool/tidepool",
              "87",
              "Retry flaky uploads with backoff",
              { author: a.login, checks: "success", comments: 6 },
            ),
            item(a, "pull", "checksFailing", "demo/orchard", "42", "Sync tasks across devices", {
              author: a.login,
              checks: "failure",
              comments: 1,
            }),
            item(a, "pull", "readyToMerge", "lumen/api", "321", "Document the pagination headers", {
              author: a.login,
              checks: "success",
              comments: 2,
            }),
            item(
              a,
              "pull",
              "waitingForReview",
              "quartz/quartz-cli",
              "1204",
              "Add a --json flag to status",
              { author: a.login, checks: "pending" },
            ),
            item(a, "pull", "draft", "demo/orchard", "37", "Release 0.3 notes", {
              author: a.login,
              draft: true,
            }),
            item(
              a,
              "issue",
              "assigned",
              "demo/orchard",
              "39",
              "Tab titles overflow on narrow windows",
              { comments: 4 },
            ),
            item(
              a,
              "issue",
              "assigned",
              "tidepool/tidepool",
              "77",
              "Crash when the sync folder is removed",
            ),
            item(a, "pull", "involved", "fern/fern-ui", "590", "Popover: respect reduced motion", {
              author: "mira-k",
              checks: "success",
              comments: 8,
            }),
          );
        } else if (a.kind === "gitlab") {
          items.push(
            item(
              a,
              "pull",
              "needsReview",
              "aurora/platform/web",
              "12",
              "Move the theme tokens to CSS layers",
              { checks: "success" },
            ),
            item(
              a,
              "issue",
              "assigned",
              "aurora/platform/web",
              "8",
              "Dark theme: focus rings are invisible",
            ),
          );
        } else if (a.kind === "jira") {
          items.push(
            ...jiraIssues.slice(0, 2).map((i) =>
              item(a, "issue", "assigned", i.key.split("-")[0] ?? "", i.key, i.title, {
                author: "Grace Hopper",
              }),
            ),
          );
        }
      }
      return ok({ items, failures: [] });
    },
    async issueTracker(path) {
      const jira = jiraLink && accounts.find((a) => a.kind === "jira" && a.host === jiraLink?.site);
      if (jira && jiraLink) {
        await delay(latency / 3);
        return ok({
          accountId: jira.id,
          kind: "jira" as const,
          name: jiraLink.project,
          webUrl: `${jira.host}/browse/${jiraLink.project}`,
          issueUrl: `${jira.host}/browse/`,
        });
      }
      const repo = okOf(await this.hostedRepo(path));
      return ok(
        repo && {
          accountId: repo.accountId,
          kind: repo.kind,
          name: `${repo.owner}/${repo.name}`,
          webUrl: repo.webUrl,
          issueUrl: `${repo.webUrl}/issues/`,
        },
      );
    },
    async issues(path) {
      await delay(latency * 2);
      const t = okOf(await this.issueTracker(path));
      if (!t)
        return err("invalid_input", "invalid input: no connected account reaches this repository");
      if (t.kind === "jira") return ok(t.name === "ORC" ? jiraIssues : []);
      return ok(issues.filter((i) => i.state === "open"));
    },
    async createIssue(path, title) {
      await delay(latency * 2);
      if (!title.trim()) return err("invalid_input", "invalid input: an issue needs a title");
      const t = okOf(await this.issueTracker(path));
      if (t?.kind === "jira") {
        const n = Math.max(...jiraIssues.map((i) => Number(i.key.split("-")[1]))) + 1;
        const issue = { ...jiraIssue(n, title.trim(), null, 0), key: `${t.name}-${n}` };
        issue.url = `${t.issueUrl}${issue.key}`;
        jiraIssues = [issue, ...jiraIssues];
        return ok(issue);
      }
      const number =
        Math.max(...issues.map((i) => Number(i.key)), ...pulls.map((p) => p.number)) + 1;
      const issue: Issue = {
        key: String(number),
        title: title.trim(),
        url: `https://github.com/demo/orchard/issues/${number}`,
        state: "open",
        author: "ada-lovegood",
        assignees: [],
        labels: [],
        comments: 0,
        updatedAt: new Date().toISOString(),
      };
      issues = [issue, ...issues];
      return ok(issue);
    },
    async linkIssue(_path, branch, key) {
      await delay(latency / 3);
      issueLinks.set(branch, key);
      return ok(null);
    },
    async jiraProjects(id) {
      await delay(latency * 2);
      if (!accounts.some((a) => a.id === id && a.kind === "jira"))
        return err("invalid_input", "invalid input: this is not a Jira account");
      return ok(jiraProjects);
    },
    async setJiraProject(_path, accountId, project) {
      await delay(latency / 3);
      const a = accounts.find((x) => x.id === accountId && x.kind === "jira");
      jiraLink = a && project ? { site: a.host, project } : null;
      return ok(null);
    },
    async issueLinks() {
      await delay(latency / 3);
      return ok([...issueLinks.entries()]);
    },
    async hostedRepo() {
      await delay(latency / 3);
      const gh = accounts.find((a) => a.kind === "github");
      const origin = remotes.find((r) => r.name === "origin");
      if (!gh || !origin) return ok(null);
      return ok({
        accountId: gh.id,
        kind: "github" as const,
        remote: "origin",
        owner: "demo",
        name: "orchard",
        webUrl: "https://github.com/demo/orchard",
      });
    },
    async pullRequests() {
      await delay(latency * 2);
      if (!accounts.some((a) => a.kind === "github"))
        return err("invalid_input", "invalid input: no connected account reaches this repository");
      return ok(pulls.map((p) => ({ ...p })));
    },
    async pullRequestDetail(_path, number) {
      await delay(latency * 2);
      const p = pulls.find((x) => x.number === number);
      if (!p)
        return err(
          "invalid_input",
          `invalid input: Could not resolve to a PullRequest with the number of ${number}.`,
        );
      const files: PullFile[] = [
        { path: "src/sync/queue.ts", additions: 84, deletions: 0, change: "added" },
        { path: "src/sync/index.ts", additions: 21, deletions: 6, change: "modified" },
        { path: "src/store/tasks.ts", additions: 12, deletions: 9, change: "modified" },
        { path: "src/legacy/poll.ts", additions: 0, deletions: 31, change: "deleted" },
      ];
      const commits: PullCommit[] = [
        "Add an offline queue for task changes",
        "Replay queued changes in order",
        "Drop the polling fallback",
        "Test a week offline",
      ].map((summary, i) => ({
        sha: (String(number) + String(i)).repeat(14).slice(0, 40),
        summary,
        author: p.author,
        date: hours(40 - i * 8),
      }));
      return ok({
        pull: { ...p },
        body:
          number === 35
            ? "Fixes a typo in the install section."
            : "Tasks edited on one device now show up on the others.\n\n- Changes made offline are queued and replayed in order\n- The polling fallback is gone\n\nCloses #28.",
        createdAt: hours(48),
        additions: 117,
        deletions: 46,
        mergeable: p.state === "open" ? number !== 37 : null,
        mergeMethods: ["merge", "squash", "rebase"],
        viewerIsAuthor: p.author === "ada-lovegood",
        commits,
        totalCommits: commits.length,
        files,
        totalFiles: files.length,
        comments: (pullComments.get(number) ?? []).map((c) => ({ ...c })),
      });
    },
    async reviewPullRequest(_path, number, event, body) {
      await delay(latency * 2);
      if (event !== "approve" && !body.trim())
        return err("invalid_input", "invalid input: write what should change");
      const review =
        event === "approve"
          ? "approved"
          : event === "requestChanges"
            ? "changesRequested"
            : "commented";
      pullComments.set(number, [
        ...(pullComments.get(number) ?? []),
        { author: "ada-lovegood", body: body.trim(), date: new Date().toISOString(), review },
      ]);
      pulls = pulls.map((p) =>
        p.number !== number
          ? p
          : {
              ...p,
              reviewers: [
                ...p.reviewers.filter((r) => r.name !== "ada-lovegood"),
                { name: "ada-lovegood", state: review },
              ],
            },
      );
      return ok(null);
    },
    async commentPullRequest(_path, number, body) {
      await delay(latency * 2);
      if (!body.trim()) return err("invalid_input", "invalid input: the comment is empty");
      pullComments.set(number, [
        ...(pullComments.get(number) ?? []),
        { author: "ada-lovegood", body: body.trim(), date: new Date().toISOString(), review: null },
      ]);
      return ok(null);
    },
    async retargetPullRequest(_path, number, base) {
      await delay(latency);
      pulls = pulls.map((x) => (x.number === number ? { ...x, baseBranch: base } : x));
      return ok(null);
    },
    async nearestPullBase(_path, head, candidates) {
      await delay(latency / 3);
      // feature/due-dates was branched off feature/sync.
      const stacked: Record<string, string> = { "feature/due-dates": "feature/sync" };
      const on = stacked[head];
      return ok(candidates.find((c) => on && c.endsWith(`/${on}`)) ?? candidates[0] ?? null);
    },
    async staleStackBase(_path, branch, candidates) {
      await delay(latency / 3);
      const stale = branch === "experiment/offline" && !restacked.has(branch);
      return ok(stale ? (candidates.find(([n]) => n === 31)?.[0] ?? null) : null);
    },
    async restackOnto(_path, onto) {
      await delay(latency);
      restacked.add("experiment/offline");
      journaled("branchMoved", `restack experiment/offline onto ${onto}`);
      return ok(outcome("done", `restack {branch} onto ${onto}`));
    },
    async mergePullRequest(_path, number) {
      await delay(latency * 3);
      const p = pulls.find((x) => x.number === number);
      if (!p || p.state !== "open")
        return err("invalid_input", "invalid input: Pull Request is not mergeable");
      if (number === 37)
        return err("invalid_input", "invalid input: Pull Request is still a draft");
      pulls = pulls.map((x) =>
        x.number === number ? { ...x, state: "merged", updatedAt: new Date().toISOString() } : x,
      );
      return ok(null);
    },
    async createPullRequest(_path, pull) {
      await delay(latency * 2);
      if (!pull.title.trim())
        return err("invalid_input", "invalid input: the pull request needs a title");
      if (pulls.some((p) => p.headBranch === pull.head))
        return err(
          "invalid_input",
          `invalid input: A pull request already exists for demo:${pull.head}.`,
        );
      const number = Math.max(...pulls.map((p) => p.number)) + 1;
      const url = `https://github.com/demo/orchard/pull/${number}`;
      pulls = [
        {
          number,
          state: "open",
          title: pull.title.trim(),
          url,
          author: "ada-lovegood",
          draft: pull.draft,
          headBranch: pull.head,
          headFork: null,
          headSha: String(number).repeat(20).slice(0, 40),
          baseBranch: pull.base,
          labels: [],
          reviewers: [],
          checks: "pending",
          updatedAt: new Date().toISOString(),
        },
        ...pulls,
      ];
      return ok({ number, url });
    },
    async fetchPullRequest(opId, _path, _remote, number) {
      return simulateOp(opId, `fetch pull request #${number}`, ["Receiving objects"]);
    },
    async hostingSignOut(id) {
      await delay(latency / 3);
      accounts = accounts.filter((a) => a.id !== id);
      return ok(null);
    },
    async listProfiles() {
      await delay(latency / 3);
      return ok(profilesState());
    },
    async saveProfile(profile) {
      await delay(latency / 3);
      if (!profile.name.trim() || !profile.gitName.trim() || !profile.gitEmail.includes("@"))
        return err("invalid_input", "a profile needs a name and an identity");
      if (profile.id === 0)
        profiles.push({ ...profile, id: Math.max(0, ...profiles.map((p) => p.id)) + 1 });
      else profiles = profiles.map((p) => (p.id === profile.id ? profile : p));
      return ok(profilesState());
    },
    async deleteProfile(id) {
      await delay(latency / 3);
      profiles = profiles.filter((p) => p.id !== id);
      if (activeProfile === id) activeProfile = null;
      return ok(profilesState());
    },
    async setActiveProfile(id) {
      await delay(latency / 3);
      activeProfile = id;
      return ok(profilesState());
    },
    async listHooks() {
      await delay(latency / 3);
      return ok(["commit-msg", "pre-commit"]);
    },
    async createCommit(_path, request) {
      await delay(latency);
      if (!request.summary.trim()) return err("invalid_input", "commit summary is empty");
      if (wt.staged.length === 0 && !request.amend)
        return err("git_failed", "nothing added to commit");
      if (/wip/i.test(request.summary) && !request.skipHooks)
        return err(
          "git_failed",
          'git exited with status Some(1): commit-msg: "WIP" commits are not allowed on main.\nRename the commit or tick Skip hooks.',
        );
      wt.staged = [];
      journaled(request.amend ? "amend" : "commit", request.summary);
      return ok({
        sha: "f".repeat(40),
        hookOutput: request.skipHooks
          ? ""
          : "pre-commit: eslint … 3 files checked, no problems\npre-commit: prettier … ok",
      });
    },
    async listWorktrees(path) {
      await delay(latency / 3);
      for (const w of worktrees) worktreeParent.set(w.path, path);
      const head = demoRows[graphFixture.headRow ?? 0]?.sha ?? null;
      return ok([
        {
          path,
          name: nameOf(path),
          branch: graphFixture.headBranch,
          head,
          isMain: true,
          isCurrent: true,
          locked: false,
          prunable: false,
          changes: wt.staged.length + wt.unstaged.length,
        },
        ...worktrees,
      ]);
    },
    async addWorktree(path, request) {
      await delay(latency);
      worktreeParent.set(request.path, path);
      const ref = [...demoRefs, ...createdBranches].find((r) => r.short === request.branch);
      worktrees.push({
        path: request.path,
        name: nameOf(request.path),
        branch: request.branch,
        head: demoRows[ref?.row ?? graphFixture.headRow ?? 0]?.sha ?? null,
        isMain: false,
        isCurrent: false,
        locked: false,
        prunable: false,
        changes: 0,
      });
      return ok(request.path);
    },
    async agentClis() {
      await delay(latency / 3);
      return ok([
        {
          id: "claude",
          name: "Claude Code",
          program: "/usr/local/bin/claude",
          statusHooks: true,
        },
        { id: "codex", name: "Codex CLI", program: "/usr/local/bin/codex", statusHooks: false },
        {
          id: "opencode",
          name: "OpenCode",
          program: "/usr/local/bin/opencode",
          statusHooks: false,
        },
      ]);
    },
    async agentSessions(path) {
      await delay(latency / 3);
      return ok(
        agentCards.map((c) => {
          const w = worktrees.find((x) => x.path === c.session.worktree);
          return {
            ...c,
            session: { ...c.session, repo: path },
            exists: !!w,
            changes: w?.changes ?? 0,
          };
        }),
      );
    },
    async createAgentSession(path, request) {
      await delay(latency);
      if (!request.title.trim()) return err("invalid_input", "a session needs a short title");
      if (worktrees.some((w) => w.branch === request.branch))
        return err(
          "git_failed",
          `git exited with status 128: fatal: a branch named '${request.branch}' already exists`,
        );
      const w = agentWorktree(request.branch, 0);
      worktrees.push(w);
      worktreeParent.set(w.path, path);
      const session: AgentSession = {
        id: nextAgentId++,
        repo: path,
        worktree: w.path,
        branch: request.branch,
        base: request.base ?? "main",
        title: request.title.trim(),
        agent: request.agent,
        issue: request.issue,
        statusHooks: request.statusHooks,
        created: Date.now(),
      };
      agentCards = [
        {
          session,
          exists: true,
          changes: 0,
          ahead: 0,
          behind: 0,
          lastCommit: null,
          lastCommitAt: null,
          status: request.statusHooks ? { state: "ready", at: Date.now() } : null,
        },
        ...agentCards,
      ];
      return ok(session);
    },
    async agentLaunch(id) {
      await delay(latency / 3);
      const c = agentCards.find((x) => x.session.id === id);
      if (!c) return err("invalid_input", `no agent session ${id}`);
      return ok({
        cwd: c.session.worktree,
        program: `/usr/local/bin/${c.session.agent}`,
        settings: c.session.statusHooks
          ? `/home/demo/code/aurora-web/.git/worktrees/${nameOf(c.session.worktree)}/arbor-claude-settings.json`
          : null,
      });
    },
    async removeAgentSession(_path, id, removeWorktree) {
      await delay(latency / 2);
      const c = agentCards.find((x) => x.session.id === id);
      if (!c) return err("invalid_input", `no agent session ${id}`);
      if (removeWorktree) {
        const w = worktrees.find((x) => x.path === c.session.worktree);
        if (w && w.changes > 0)
          return err(
            "git_failed",
            `git exited with status 128: fatal: '${w.path}' contains modified or untracked files, use --force to delete it`,
          );
        worktrees = worktrees.filter((x) => x.path !== c.session.worktree);
      }
      agentCards = agentCards.filter((x) => x.session.id !== id);
      return ok(null);
    },
    async removeWorktree(_path, worktreePath) {
      await delay(latency / 2);
      const target = worktrees.find((w) => w.path === worktreePath);
      if (target && target.changes > 0)
        return err(
          "git_failed",
          `git exited with status 128: fatal: '${worktreePath}' contains modified or untracked files, use --force to delete it`,
        );
      worktrees = worktrees.filter((w) => w.path !== worktreePath);
      return ok(null);
    },
    async listSubmodules() {
      await delay(latency / 3);
      return ok(submodules);
    },
    async updateSubmodule(_path, path) {
      await delay(latency * 2);
      submodules = submodules.map((m) => (m.path === path ? { ...m, state: "upToDate" } : m));
      return ok(null);
    },
    async addSubmodule(opId, _path, url, path) {
      const r = await simulateOp(opId, `submodule add ${path}`, ["Cloning", "Receiving objects"]);
      if (r.status === "ok") {
        if (url.startsWith("-") || path.includes(".."))
          return err("invalid_input", `invalid submodule path: ${path}`);
        submodules = [
          ...submodules,
          { path, name: nameOf(path), sha: "0".repeat(40), state: "upToDate" },
        ];
      }
      return r;
    },
    async removeSubmodule(_path, path) {
      await delay(latency);
      submodules = submodules.filter((m) => m.path !== path);
      return ok(null);
    },
    async lfsStatus() {
      await delay(latency / 3);
      return ok(lfs);
    },
    async lfsInstall() {
      await delay(latency / 2);
      lfs = { ...lfs, ready: true };
      return ok(null);
    },
    async lfsTrack(_path, pattern, track) {
      await delay(latency / 2);
      const patterns = lfs.patterns.filter((p) => p.pattern !== pattern);
      lfs = {
        ...lfs,
        patterns: track ? [...patterns, { pattern, source: ".gitattributes" }] : patterns,
      };
      return ok(null);
    },
    async lfsPull(opId) {
      const r = await simulateOp(opId, "lfs pull", ["Downloading LFS objects"]);
      if (r.status === "ok") lfs = { ...lfs, missing: 0 };
      return r;
    },
    async flowConfig() {
      await delay(latency / 3);
      return ok(flowCfg);
    },
    async flowInit(_path, config) {
      await delay(latency / 2);
      if (config.main === config.develop)
        return err("invalid_input", "the main and develop branches must differ");
      flowCfg = config;
      if (![...demoRefs, ...createdBranches].some((r) => r.short === config.develop))
        createdBranches.push({
          name: `refs/heads/${config.develop}`,
          short: config.develop,
          kind: "local",
          row: graphFixture.headRow ?? 0,
          isHead: false,
          remote: null,
          message: null,
          hidden: false,
        });
      return ok(null);
    },
    async flowStart(_path, kind, name) {
      await delay(latency / 2);
      if (!flowCfg) return err("invalid_input", "Git Flow is not set up in this repository");
      if (!name.trim() || /\s/.test(name.trim()))
        return err("invalid_input", `invalid branch name: ${name}`);
      const branch = `${flowCfg[kind]}${name.trim()}`;
      createdBranches.push({
        name: `refs/heads/${branch}`,
        short: branch,
        kind: "local",
        row: graphFixture.headRow ?? 0,
        isHead: false,
        remote: null,
        message: null,
        hidden: false,
      });
      return ok(branch);
    },
    async flowFinish(_path, kind, name) {
      await delay(latency);
      if (!flowCfg) return err("invalid_input", "Git Flow is not set up in this repository");
      const branch = `${flowCfg[kind]}${name}`;
      const at = createdBranches.findIndex((b) => b.short === branch);
      if (at !== -1) createdBranches.splice(at, 1);
      return ok({
        merges: [],
        stopped: null,
        backup: `refs/arbor/backup/branch-${branch.replace(/\//g, "-")}-1`,
        tag: kind === "feature" ? null : `${flowCfg.versionTag}${name}`,
      });
    },
    async listAuthors() {
      await delay(latency / 3);
      const counts = new Map<string, { name: string; email: string; commits: number }>();
      for (const r of demoRows) {
        const a = counts.get(r.authorEmail) ?? {
          name: r.authorName,
          email: r.authorEmail,
          commits: 0,
        };
        a.commits++;
        counts.set(r.authorEmail, a);
      }
      return ok([...counts.values()].sort((a, b) => b.commits - a.commits));
    },
    async commitStats(_path, shas) {
      await delay(latency / 4);
      // Deterministic pseudo-random sizes from the commit id.
      return ok(
        shas.map((sha) => {
          const n = parseInt(sha.slice(0, 6), 16) || 1;
          return {
            sha,
            files: 1 + (n % 7),
            additions: (n >> 3) % 240,
            deletions: (n >> 11) % 90,
          };
        }),
      );
    },
    async rangeFiles(_path, from, to) {
      await delay(latency / 2);
      const a = demoRows.findIndex((r) => r.sha === to);
      const b = demoRows.findIndex((r) => r.sha === from);
      if (a < 0 || b < 0) return err("invalid_input", "unknown revision");
      // Rows run newest first: `to` .. `from`. Later commits win for the same path.
      const byPath = new Map<string, ReturnType<typeof filesFor>[number]>();
      for (const row of demoRows.slice(Math.min(a, b), Math.max(a, b) + 1).reverse()) {
        if (row.kind !== "merge") filesFor(row.sha).forEach((f) => byPath.set(f.path, f));
      }
      return ok([...byPath.values()]);
    },
    async compareFiles(path, from, to) {
      // Close enough for the mock: what changed after `from`, up to `to`.
      const all = await backend.commands.rangeFiles(path, from, to);
      if (all.status !== "ok") return all;
      const own = new Set(filesFor(from).map((f) => f.path));
      return ok(all.data.filter((f) => !own.has(f.path) || f.status !== "added"));
    },
    async branchTracking() {
      return ok([
        { branch: "main", upstream: "origin/main", ahead: 2, behind: 0, gone: false },
        {
          branch: "feature/sync",
          upstream: "origin/feature/sync",
          ahead: 1,
          behind: 3,
          gone: false,
        },
        {
          branch: "experiment/offline",
          upstream: "origin/experiment/offline",
          ahead: 0,
          behind: 0,
          gone: true,
        },
        {
          branch: "release/0.3",
          upstream: "origin/release/0.3",
          ahead: 0,
          behind: 1,
          gone: false,
        },
      ]);
    },
    async commitSignature(_path, sha) {
      await delay(latency / 3);
      const i = demoRows.findIndex((r) => r.sha === sha);
      if (i < 0) return err("invalid_input", `unknown revision ${sha}`);
      if (i % 3 === 2) return ok({ status: "unsigned", format: null, signer: null, key: null });
      const verified = i % 3 === 0;
      return ok({
        status: verified ? "verified" : "unverified",
        format: verified ? "ssh" : "openpgp",
        signer: verified ? (demoRows[i]?.authorEmail ?? null) : null,
        key: verified ? "SHA256:mJ3vbR8cK1y2PqT0aZ7d4H6nVw5xLs9eUfGiCkN0oQE" : "4AEE18F83AFDEB23",
      });
    },
    async signingConfig() {
      await delay(latency / 3);
      return ok(signing);
    },
    async setSigningConfig(_path, _scope, config) {
      await delay(latency / 3);
      signing = config;
      return ok(null);
    },
    async signingKeys() {
      await delay(latency / 2);
      return ok([
        { format: "ssh", id: "~/.ssh/id_ed25519.pub", label: "id_ed25519.pub · demo@example.com" },
        { format: "openpgp", id: "4AEE18F83AFDEB23", label: "Demo User <demo@example.com>" },
      ]);
    },
    async generateSshKey(name, comment) {
      await delay(latency * 2);
      return ok({
        path: `~/.ssh/${name}.pub`,
        publicKey:
          `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockKeyForTheDemoOnly0000000000000000 ${comment}`.trim(),
      });
    },
    async commitDetails(_path, sha) {
      await delay(latency / 2);
      const row = demoRows.find((r) => r.sha === sha);
      if (!row) return err("invalid_input", `unknown revision ${sha}`);
      const shift = Math.floor(now / 1000) - 7 * 60 - (demoRows[0]?.authorTime ?? 0);
      return ok({
        sha,
        parents: row.parents.map((p) => demoRows[p]?.sha ?? ""),
        authorName: row.authorName,
        authorEmail: row.authorEmail,
        authorTime: row.authorTime + shift,
        committerName: row.authorName,
        committerEmail: row.authorEmail,
        committerTime: row.authorTime + shift,
        message:
          row.kind === "merge"
            ? row.summary
            : `${row.summary}

This change keeps the **task list** responsive and adds tests.

- Covers the empty state
- Updates \`docs/usage.md\``,
        files: row.kind === "merge" ? [] : filesFor(sha),
      });
    },
    async fileImages() {
      await delay(latency / 3);
      // Two versions of a small logo: the new one recolours the leaf and adds a dot.
      const logo = (leaf: string, dot: boolean) =>
        "data:image/svg+xml;base64," +
        btoa(
          `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120" viewBox="0 0 160 120">` +
            `<rect x="20" y="20" width="120" height="80" rx="12" fill="#2f6feb"/>` +
            `<circle cx="80" cy="60" r="24" fill="${leaf}"/>` +
            (dot ? `<circle cx="122" cy="34" r="8" fill="#f2cc60"/>` : "") +
            `</svg>`,
        );
      return ok({ old: logo("#3fb950", false), new: logo("#a371f7", true) });
    },
    async fileDiff(_path, target, file) {
      await delay(latency / 3);
      if (isImagePath(file))
        return ok({
          path: file,
          oldPath: null,
          oldText: "",
          newText: "",
          binary: true,
          oldSize: 1840,
          newSize: 2112,
          hunks: [],
        });
      const base = [
        `// ${file}`,
        'import { loadTasks, saveTasks } from "./storage";',
        "",
        "export interface Task {",
        "  id: string;",
        "  title: string;",
        "  done: boolean;",
        "}",
        "",
        "export function addTask(tasks: Task[], title: string): Task[] {",
        "  const task = { id: crypto.randomUUID(), title, done: false };",
        "  return [...tasks, task];",
        "}",
        "",
        "export function toggle(tasks: Task[], id: string): Task[] {",
        "  return tasks.map((t) => (t.id === id ? { ...t, done: !t.done } : t));",
        "}",
        "",
        "export function remove(tasks: Task[], id: string): Task[] {",
        "  return tasks.filter((t) => t.id !== id);",
        "}",
      ];
      const next = [...base];
      next.splice(6, 1, "  done: boolean;", "  due?: Date;");
      next.splice(
        11,
        1,
        '  if (!title.trim()) throw new Error("empty title");',
        "  const task = { id: crypto.randomUUID(), title: title.trim(), done: false };",
      );
      next.splice(21, 0, "  saveTasks(tasks);");
      const added =
        target.kind === "unstaged" &&
        wt.unstaged.some((f) => f.path === file && f.status === "untracked");
      const oldText = added ? "" : base.join("\n") + "\n";
      const newText = next.join("\n") + "\n";
      const hunks = added
        ? [
            {
              oldStart: 0,
              oldLines: 0,
              newStart: 1,
              newLines: next.length,
              header: "",
              lines: next.map((l) => `+${l}`),
            },
          ]
        : [
            {
              oldStart: 4,
              oldLines: 7,
              newStart: 4,
              newLines: 8,
              header: "export interface Task {",
              lines: [
                "export interface Task {",
                "  id: string;",
                "  title: string;",
                "  done: boolean;",
                "}",
                "",
                "export function addTask(tasks: Task[], title: string): Task[] {",
              ]
                .map((l) => ` ${l}`)
                .toSpliced(4, 0, "+  due?: Date;"),
            },
            {
              oldStart: 9,
              oldLines: 7,
              newStart: 10,
              newLines: 8,
              header: "",
              lines: [
                " ",
                " export function addTask(tasks: Task[], title: string): Task[] {",
                "-  const task = { id: crypto.randomUUID(), title, done: false };",
                '+  if (!title.trim()) throw new Error("empty title");',
                "+  const task = { id: crypto.randomUUID(), title: title.trim(), done: false };",
                "   return [...tasks, task];",
                " }",
                " ",
              ],
            },
            {
              oldStart: 18,
              oldLines: 4,
              newStart: 20,
              newLines: 5,
              header: "export function toggle",
              lines: [
                " ",
                " export function remove(tasks: Task[], id: string): Task[] {",
                "+  saveTasks(tasks);",
                "   return tasks.filter((t) => t.id !== id);",
                " }",
              ],
            },
          ];
      return ok({
        path: file,
        oldPath: null,
        oldText,
        newText,
        binary: false,
        oldSize: oldText.length,
        newSize: newText.length,
        hunks,
      });
    },
    async applyLines(_path, file, _lines, op) {
      await delay(latency / 3);
      if (op === "stage") wt.unstaged = move(wt.unstaged, wt.staged, [file]);
      if (op === "unstage") wt.staged = move(wt.staged, wt.unstaged, [file]);
      return ok(null);
    },
    async saveWorktreeFile() {
      return ok(null);
    },
    async watchRepository() {
      return ok(null);
    },
    async unwatchRepository() {},
    async terminalShells() {
      return ["bash", "zsh"];
    },
    async terminalOpen(cwd: string) {
      return ok(terminals.open(cwd));
    },
    async terminalWrite(id: number, data: string) {
      terminals.write(id, data);
      return ok(null);
    },
    async terminalResize() {
      return ok(null);
    },
    async terminalClose(id: number) {
      terminals.close(id);
    },
    async externalTools() {
      return ok([
        {
          id: "vscode",
          name: "Visual Studio Code",
          kind: "editor" as const,
          program: "/usr/local/bin/code",
        },
        { id: "zed", name: "Zed", kind: "editor" as const, program: "/usr/local/bin/zed" },
        {
          id: "windows-terminal",
          name: "Windows Terminal",
          kind: "terminal" as const,
          program: "/usr/local/bin/wt",
        },
        { id: "meld", name: "Meld", kind: "diff" as const, program: "/usr/bin/meld" },
      ]);
    },
    async worktreeFiles() {
      await delay(latency / 2);
      return ok(
        [...wt.staged, ...wt.unstaged]
          .filter((f) => f.status !== "untracked")
          .map((f) => ({
            path: f.path,
            oldPath: f.oldPath,
            status: f.status,
            additions: 3,
            deletions: 1,
            binary: false,
          })),
      );
    },
    async resetPreview(_path, target) {
      await delay(latency / 3);
      const head = graphFixture.headRow ?? 0;
      const row = demoRows.findIndex((r) => r.sha === target);
      return ok({
        branch: graphFixture.headBranch,
        leaving: Math.max(0, row - head),
        arriving: row >= 0 && row < head ? head - row : 0,
        files: Math.max(1, Math.abs(row - head) * 2),
        dirty: wt.staged.length + wt.unstaged.length,
      });
    },
    async addIgnore(_path, pattern) {
      await delay(latency / 2);
      const hit = ignoredBy(pattern);
      const before = wt.unstaged.length;
      wt.unstaged = wt.unstaged.filter((f) => f.status !== "untracked" || !hit(f.path));
      return ok(wt.unstaged.length !== before);
    },
    async ignorePreview(_path, pattern) {
      await delay(latency / 3);
      const hit = ignoredBy(pattern);
      return ok(
        wt.unstaged.filter((f) => f.status === "untracked" && hit(f.path)).map((f) => f.path),
      );
    },
    async applyPatchFile() {
      await delay(latency);
      if (!wt.unstaged.some((f) => f.path === "src/app.ts"))
        wt.unstaged.push({ path: "src/app.ts", oldPath: null, status: "modified" });
      return ok({ files: ["src/app.ts"], conflicts: [] });
    },
    async savePatch(path, sha, _title, fileName) {
      await delay(latency / 2);
      console.info(`format-patch ${sha}`);
      return ok(`${path}/${fileName}`);
    },
    async mergePreview(_path, target) {
      await delay(latency / 2);
      const conflicts = conflictsWith(target);
      return ok({ upToDate: target === "main", fastForward: false, conflicts });
    },
    async pausedOperation() {
      return ok(paused ? { ...paused, conflicts: [...paused.conflicts] } : null);
    },
    async mergeBranch(_path, target, mode) {
      const label = `merge ${target} into`;
      if (mode === "squash") {
        await delay(latency);
        return ok(outcome("staged", label, conflictsWith(target)));
      }
      return startOp({ kind: "merge", target }, label, target);
    },
    async rebaseOnto(_path, onto) {
      return startOp(
        { kind: "rebase", branch: graphFixture.headBranch, step: 2, total: 3, stoppedAt: null },
        `rebase {branch} onto ${onto}`,
        onto,
      );
    },
    async fileHistory(_path, file, folder, skip, limit) {
      await delay(latency / 2);
      const shift = Math.floor(now / 1000) - 7 * 60 - (demoRows[0]?.authorTime ?? 0);
      const step = folder ? 2 : 3;
      const all = demoRows.filter((r) => r.kind === "commit").filter((_, i) => i % step === 0);
      const dir = file.replace(/\/$/, "");
      // A file's oldest commits use its previous name, to show renames being followed.
      const renameAt = Math.floor(all.length * 0.6);
      const oldName = dir.replace(/([^/]+)$/, "old-$1");
      return ok(
        all.slice(skip, skip + limit).map((row, k) => {
          const i = k + skip;
          const files: HistoryFile[] = folder
            ? [
                { path: `${dir}/index.ts`, oldPath: null, status: "modified" },
                ...(i % 3 === 0
                  ? [{ path: `${dir}/helpers.ts`, oldPath: null, status: "modified" as const }]
                  : []),
              ]
            : i === renameAt
              ? [{ path: dir, oldPath: oldName, status: "renamed" }]
              : [
                  {
                    path: i > renameAt ? oldName : dir,
                    oldPath: null,
                    status: i === all.length - 1 ? "added" : "modified",
                  },
                ];
          return {
            sha: row.sha,
            parents: row.parents.map((p) => demoRows[p]?.sha ?? ""),
            authorName: row.authorName,
            authorEmail: row.authorEmail,
            authorTime: row.authorTime + shift,
            summary: row.summary,
            files,
          };
        }),
      );
    },
    async blameFile(_path, file) {
      await delay(latency / 2);
      const shift = Math.floor(now / 1000) - 7 * 60 - (demoRows[0]?.authorTime ?? 0);
      const rows = demoRows.filter((r) => r.kind === "commit").filter((_, i) => i % 3 === 0);
      const commits: BlameCommit[] = rows.slice(0, 6).map((row) => ({
        sha: row.sha,
        authorName: row.authorName,
        authorEmail: row.authorEmail,
        authorTime: row.authorTime + shift,
        summary: row.summary,
        path: file,
        uncommitted: false,
      }));
      commits.push({
        sha: "0".repeat(40),
        authorName: "Not Committed Yet",
        authorEmail: "not.committed.yet",
        authorTime: Math.floor(now / 1000),
        summary: "",
        path: file,
        uncommitted: true,
      });
      const text = [
        `// ${file}`,
        'import { loadTasks, saveTasks } from "./storage";',
        "",
        "export interface Task {",
        "  id: string;",
        "  title: string;",
        "  done: boolean;",
        "  due?: Date;",
        "}",
        "",
        "export function addTask(tasks: Task[], title: string): Task[] {",
        '  if (!title.trim()) throw new Error("empty title");',
        "  const task = { id: crypto.randomUUID(), title: title.trim(), done: false };",
        "  return [...tasks, task];",
        "}",
        "",
        "export function toggle(tasks: Task[], id: string): Task[] {",
        "  return tasks.map((t) => (t.id === id ? { ...t, done: !t.done } : t));",
        "}",
        "",
        "export function remove(tasks: Task[], id: string): Task[] {",
        "  saveTasks(tasks);",
        "  return tasks.filter((t) => t.id !== id);",
        "}",
      ];
      // Blocks of lines from the oldest commit to the newest, the last lines uncommitted.
      const owner = [5, 5, 5, 4, 4, 4, 5, 1, 5, 5, 3, 0, 0, 3, 3, 5, 2, 2, 2, 5, 4, 6, 4, 4];
      return ok({
        commits,
        lines: owner.slice(0, text.length),
        text: text.join("\n"),
        binary: false,
      });
    },
    async conflictFile(_path, file) {
      await delay(latency / 2);
      if (!paused?.conflicts.includes(file))
        return err("invalid_input", `not a conflicted file: ${file}`);
      const name = file.split("/").pop() ?? file;
      return ok({
        path: file,
        hasBase: true,
        hasOurs: true,
        hasTheirs: true,
        binary: false,
        finalNewline: true,
        regions: conflictRegions(name),
      });
    },
    async resolveConflict(_path, file) {
      await delay(latency / 2);
      if (paused) paused.conflicts = paused.conflicts.filter((c) => c !== file);
      return ok(null);
    },
    async markConflictResolved(_path, file) {
      await delay(latency / 2);
      if (paused) paused.conflicts = paused.conflicts.filter((c) => c !== file);
      return ok(null);
    },
    async takeConflictSide(_path, files) {
      await delay(latency / 2);
      if (paused) paused.conflicts = paused.conflicts.filter((c) => !files.includes(c));
      return ok(null);
    },
    async openConflictInTool() {
      await delay(latency / 2);
      return ok(null);
    },
    async rebasePlan(_path, onto) {
      await delay(latency / 2);
      // `onto..HEAD`: the rows reachable from HEAD but not from `onto`, newest first.
      const rowOf = (rev: string) => {
        const ref = demoRefs.find((r) => r.short === rev && r.kind !== "stash");
        if (ref) return ref.row;
        const i = demoRows.findIndex((r) => r.sha.startsWith(rev));
        return i < 0 ? undefined : i;
      };
      const reach = (from: number | undefined) => {
        const seen = new Set<number>();
        const stack = from === undefined ? [] : [from];
        while (stack.length) {
          const i = stack.pop() as number;
          if (seen.has(i)) continue;
          seen.add(i);
          stack.push(...(demoRows[i]?.parents ?? []));
        }
        return seen;
      };
      const base = rowOf(onto);
      if (base === undefined) return err("invalid_input", `unknown revision ${onto}`);
      const head = demoRefs.find((r) => r.kind === "local" && r.isHead)?.row ?? 0;
      const excluded = reach(base);
      const range = [...reach(head)].filter((i) => !excluded.has(i)).sort((a, b) => a - b);
      const rows = range.map((i) => demoRows[i] as GraphRow);
      return ok({
        branch: graphFixture.headBranch,
        onto,
        commits: rows.map((row) => ({
          sha: row.sha,
          summary: row.summary,
          message: row.summary,
          author: row.authorName,
        })),
        merges: rows.filter((r) => r.parents.length > 1).map((r) => r.sha),
      });
    },
    async interactiveRebase(_path, onto, steps) {
      if (steps.length === 0) return err("invalid_input", "invalid input: empty rebase plan");
      return startOp(
        {
          kind: "rebase",
          branch: graphFixture.headBranch,
          step: 1,
          total: steps.length,
          stoppedAt: null,
        },
        `interactive rebase {branch} onto ${onto.slice(0, 7)}`,
        onto,
      );
    },
    async cherryPick(_path, shas) {
      const label =
        shas.length === 1
          ? `cherry-pick ${(shas[0] ?? "").slice(0, 7)} onto`
          : `cherry-pick ${shas.length} commits onto`;
      return startOp({ kind: "cherryPick", sha: shas[0] ?? "" }, label, "");
    },
    async cherryPickFile() {
      await delay(latency / 2);
      return ok([]);
    },
    async revertCommit(_path, sha) {
      return startOp({ kind: "revert", sha }, `revert ${sha.slice(0, 7)} on`, "");
    },
    async resumeOperation(_path, action) {
      await delay(latency);
      if (!paused) return err("invalid_input", "invalid input: no operation is in progress");
      if (action === "continue" && paused.conflicts.length)
        return err(
          "invalid_input",
          `invalid input: ${paused.conflicts.length} file(s) still have conflicts: resolve them first`,
        );
      if (action === "skip" && !paused.canSkip)
        return err("invalid_input", "invalid input: a merge has no step to skip");
      paused = null;
      return ok(outcome(action === "abort" ? "aborted" : "done", ""));
    },
    async resetBranch(_path, target, mode) {
      await delay(latency);
      console.info(`reset --${mode} ${target}`);
      return ok(null);
    },
    async openDiffInTool(path, target, file, _oldPath, tool) {
      console.info(`diff in ${tool}: ${path} ${file} (${target.kind})`);
      return ok(null);
    },
    async openInTool(path, tool, file) {
      console.info(`open in ${tool}: ${path}${file ? ` (${file})` : ""}`);
      return ok(null);
    },
    async lastFetch() {
      return ok(lastFetchSec);
    },
    async fetchRemote(opId, path, remote) {
      const r = await simulateOp(opId, `fetch ${remote ?? "--all"}`, [
        "Receiving objects",
        "Resolving deltas",
      ]);
      if (r.status === "ok") lastFetchSec = Math.floor(Date.now() / 1000);
      const row = summaries.get(path);
      if (r.status === "ok" && row) row.lastFetch = Math.floor(Date.now() / 1000);
      return r;
    },
    async pull(opId, path, mode) {
      const row = summaries.get(path);
      // A fast-forward-only pull fails when the branch has diverged.
      if (row && mode === "fastForwardOnly" && row.ahead > 0 && row.behind > 0) {
        emit(opId, { kind: "start", label: "pull" });
        const e = err("git_failed", "fatal: Not possible to fast-forward, aborting.");
        emit(opId, { kind: "error", code: e.error.code, message: e.error.message });
        return e;
      }
      const r = await simulateOp(opId, "pull", ["Receiving objects", "Updating files"]);
      if (r.status === "ok" && row) {
        row.behind = 0;
        row.lastFetch = Math.floor(Date.now() / 1000);
      }
      return r;
    },
    async push(opId, _path, request) {
      published = journal.undo.length;
      return simulateOp(opId, request.force ? "push --force-with-lease" : "push", [
        "Compressing objects",
        "Writing objects",
      ]);
    },
    async pushTag(opId, _path, _remote, tag) {
      return simulateOp(opId, `push tag ${tag}`, ["Writing objects"]);
    },
    async pullBranch(opId, _path, name) {
      // feature/sync is both ahead and behind in the demo: it cannot fast-forward.
      if (name === "feature/sync") {
        await delay(latency);
        return err("not_fast_forward", `${name} cannot be fast-forwarded`);
      }
      return simulateOp(opId, `pull ${name}`, ["Receiving objects"]);
    },
    async deleteRemoteBranch(opId, _path, name) {
      return simulateOp(opId, `delete ${name}`, ["Writing objects"]);
    },
    async deleteRemoteBranchAt(opId, _path, name) {
      return simulateOp(opId, `delete ${name}`, ["Writing objects"]);
    },
    async mergedPullBranches(_path, candidates) {
      await delay(latency / 3);
      const kept = ["main", "master", "develop", "trunk"];
      return ok(candidates.map(([b]) => b).filter((b) => !kept.includes(b)));
    },
    async createBranch(_path, name, start) {
      await delay(latency / 2);
      const row = start ? demoRows.findIndex((r) => r.sha === start) : graphFixture.headRow;
      createdBranches.push({
        name: `refs/heads/${name}`,
        short: name,
        kind: "local",
        row: Math.max(0, row ?? 0),
        isHead: false,
        remote: null,
        message: null,
        hidden: false,
      });
      journaled("branchCreated", name);
      return ok(null);
    },
    async checkout(_path, target, kind) {
      await delay(latency / 2);
      const branch =
        kind === "detached"
          ? null
          : kind === "remote"
            ? target.split("/").slice(1).join("/")
            : target;
      return ok({ branch, autoStashed: false, stashConflict: false });
    },
    async deleteBranch(_path, name) {
      await delay(latency / 2);
      deletedBranches.add(name);
      return ok(`refs/arbor/backup/branch-${name}`);
    },
    async deleteBranches(_path, names) {
      await delay(latency / 2);
      names.forEach((n) => deletedBranches.add(n));
      return ok(names.map((n) => `refs/arbor/backup/branch-${n.replace(/\//g, "-")}`));
    },
    renameBranch: quick,
    setUpstream: quick,
    async stashPush() {
      await delay(latency / 2);
      wt.staged = [];
      wt.unstaged = [];
      return ok(null);
    },
    stashApply: quick,
    async stashRename(_path, index, message) {
      await delay(latency / 2);
      const old = demoRefs.find((r) => r.short === `stash@{${index}}`)?.message ?? "";
      const branch = /^(?:WIP on|On) ([^:]+): /.exec(old)?.[1];
      stashMessages.set(`stash@{${index}}`, branch ? `On ${branch}: ${message}` : message);
      return ok(null);
    },
    async stashDrop() {
      await delay(latency / 2);
      return ok("refs/arbor/backup/stash");
    },
    async listRestorePoints() {
      await delay(latency / 2);
      return ok(restorePoints.map((p) => ({ ...p, files: [...p.files] })));
    },
    async restorePointToStash(_path, name) {
      await delay(latency / 2);
      const p = findPoint(name);
      if (!p || !["discard", "reset", "stash"].includes(p.kind)) {
        return err("invalid_input", "invalid input: this restore point holds no changes to stash");
      }
      return ok(null);
    },
    async restorePointBranch(_path, name, branch) {
      await delay(latency / 2);
      const p = findPoint(name);
      if (!p || p.kind === "lines") {
        return err("invalid_input", "invalid input: this restore point holds no commit");
      }
      const taken =
        demoRefs.some((r) => r.kind === "local" && r.short === branch) ||
        createdBranches.some((r) => r.short === branch);
      if (taken) {
        return err("invalid_input", `invalid input: a branch named ${branch} already exists`);
      }
      createdBranches.push({
        name: `refs/heads/${branch}`,
        short: branch,
        kind: "local",
        row: Math.max(
          0,
          demoRows.findIndex((r) => r.sha === p.sha),
        ),
        isHead: false,
        remote: null,
        message: null,
        hidden: false,
      });
      journaled("branchCreated", branch);
      return ok(null);
    },
    async restorePointContent(_path, name) {
      await delay(latency / 2);
      if (findPoint(name)?.kind !== "lines") {
        return err("invalid_input", "invalid input: this restore point holds no file content");
      }
      return ok(
        [
          'import { describe, expect, it } from "vitest";',
          'import { sortTasks } from "./tasks";',
          "",
          'describe("sortTasks", () => {',
          '  it("keeps pinned tasks first", () => {',
          "    expect(sortTasks([{ id: 2 }, { id: 1, pinned: true }])[0].id).toBe(1);",
          "  });",
          "});",
          "",
        ].join("\n"),
      );
    },
    async deleteRestorePoint(_path, name) {
      await delay(latency / 2);
      restorePoints = restorePoints.filter((p) => p.name !== name);
      return ok(null);
    },
    async createTag(_path, name) {
      await delay(latency / 2);
      journaled("tagCreated", name);
      return ok(null);
    },
    deleteTag: quick,
    async listRemotes() {
      return ok(remotes.map((r) => ({ ...r })));
    },
    async addRemote(_path, name, url) {
      await delay(latency / 2);
      if (remotes.some((r) => r.name === name))
        return err("git_failed", `git exited with status 3: error: remote ${name} already exists.`);
      remotes.push({ name, fetchUrl: url, pushUrl: url });
      return ok(null);
    },
    async renameRemote(_path, from, to) {
      await delay(latency / 2);
      remotes = remotes.map((r) => (r.name === from ? { ...r, name: to } : r));
      return ok(null);
    },
    async setRemoteUrl(_path, name, url) {
      await delay(latency / 2);
      remotes = remotes.map((r) => (r.name === name ? { ...r, fetchUrl: url, pushUrl: url } : r));
      return ok(null);
    },
    async removeRemote(_path, name) {
      await delay(latency / 2);
      remotes = remotes.filter((r) => r.name !== name);
      return ok(null);
    },
    async journalState() {
      const last = journal.undo.at(-1) ?? null;
      const rewrites = last !== null && ["commit", "amend"].includes(last.kind);
      return {
        undo: last,
        redo: journal.redo.at(-1) ?? null,
        undoPublished: rewrites && journal.undo.length <= published ? "origin/main" : null,
      };
    },
    async undo() {
      await delay(latency / 2);
      const e = journal.undo.pop();
      if (!e) return err("invalid_input", "invalid input: nothing to undo");
      published = Math.min(published, journal.undo.length);
      journal.redo.push(e);
      return ok(e);
    },
    async redo() {
      await delay(latency / 2);
      const e = journal.redo.pop();
      if (!e) return err("invalid_input", "invalid input: nothing to redo");
      journal.undo.push(e);
      return ok(e);
    },
    async searchGraph(_path, query) {
      await delay(latency / 4);
      // Approximation of arbor_core::search for the demo data (file:/change: match messages).
      const terms = query.toLowerCase().match(/(\w+:)?"[^"]*"|\S+/g) ?? [];
      const shift = Math.floor(now / 1000) - 7 * 60 - (demoRows[0]?.authorTime ?? 0);
      const day = (v: string) => Date.parse(`${v}T00:00:00Z`) / 1000;
      const rows: number[] = [];
      demoRows.forEach((r, i) => {
        const msg = r.summary.toLowerCase();
        const who = `${r.authorName} ${r.authorEmail}`.toLowerCase();
        const time = r.authorTime + shift;
        const ok = terms.every((raw) => {
          const term = raw.replace(/"/g, "");
          const [key, value = ""] = term.includes(":") ? term.split(/:(.*)/) : ["", term];
          switch (key) {
            case "message":
            case "file":
            case "change":
              return msg.includes(value);
            case "author":
              return who.includes(value);
            case "sha":
              return r.sha.startsWith(value);
            case "type":
              return value === "merge"
                ? r.kind === "merge"
                : value === "stash"
                  ? r.kind === "stash"
                  : true;
            case "after":
              return time >= day(value);
            case "before":
              return time < day(value);
            default:
              if (term === "@me") return r.authorName === "Ada Lovegood";
              return (
                msg.includes(term) ||
                who.includes(term) ||
                (term.length >= 4 && r.sha.startsWith(term))
              );
          }
        });
        if (ok && terms.length > 0) rows.push(i);
      });
      return ok(rows);
    },
    async getSetting(key) {
      try {
        return ok(localStorage.getItem(`arbor-mock-setting:${key}`));
      } catch {
        return ok(null);
      }
    },
    async setSetting(key, value) {
      try {
        localStorage.setItem(`arbor-mock-setting:${key}`, value);
      } catch {
        // Mock persistence is best effort.
      }
      return ok(null);
    },
    async reopenRepositories(paths) {
      return ok(
        paths.map((p) => (recent.find((r) => r.path === p && !r.exists) ? null : repoInfo(p))),
      );
    },
    async startupRepositories() {
      return ok([]);
    },
    async pickFolder() {
      await delay(latency / 2);
      return "/home/demo/code/picked-folder";
    },
  };

  const backend: Backend = {
    commands,
    isMock: !options.media,
    async onOpEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // The mock has no files to watch.
    async onRepoChanged() {
      return () => {};
    },
    async onTerminalOutput(listener) {
      return terminals.onOutput(listener);
    },
    async onTerminalExit(listener) {
      return terminals.onExit(listener);
    },
    async onAiText(listener) {
      aiTextListeners.add(listener);
      return () => aiTextListeners.delete(listener);
    },
    // Requests from outside the app only come with `options.openRequests`.
    async onOpenRequested() {
      return () => {};
    },
  };
  return backend;
}
