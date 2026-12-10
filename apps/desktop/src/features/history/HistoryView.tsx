import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ArrowLeft, FileClock, FolderClock, GitCommitVertical, ScanText, X } from "lucide-react";
import { Button, Skeleton } from "@arbor/ui";
import { getBackend, unwrap, type Blame, type HistoryEntry } from "../../ipc";
import { useUi } from "../../app/store";
import { Tip } from "../../components/Tip";
import { relativeTime, useNow } from "../../lib/time";
import { useErrorMessage } from "../welcome/useRepoActions";
import { StatusBadge } from "../repo/FileList";
import { applyTheme, languageFor, monaco } from "../diff/monaco";
import { ageColor, ageOf, blameBlocks } from "./blame";
import type { HistoryTarget } from "./store";

const DiffView = lazy(() => import("../diff/DiffView"));

const PAGE = 200;
const short = (sha: string) => sha.slice(0, 7);

export default function HistoryView({
  repoPath,
  target,
  onChange,
  onClose,
  onJump,
}: {
  repoPath: string;
  target: HistoryTarget;
  onChange: (t: HistoryTarget) => void;
  onClose: () => void;
  /** Selects a commit in the graph. */
  onJump: (sha: string) => void;
}) {
  const { t } = useTranslation();
  const { path, folder, mode } = target;
  const name = path.replace(/\/$/, "");
  const slash = name.lastIndexOf("/");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key === "Escape" && !el?.closest(".monaco-editor, [role=dialog], input, textarea"))
        onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="flex h-full min-w-0 flex-col bg-bg-1" data-testid="history-view">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3">
        {folder ? (
          <FolderClock size={15} className="shrink-0 text-accent" />
        ) : (
          <FileClock size={15} className="shrink-0 text-accent" />
        )}
        <span className="min-w-16 shrink truncate" title={name}>
          <span className="font-medium">{name.slice(slash + 1)}</span>
          {slash >= 0 && <span className="ml-1.5 text-fg-3">{name.slice(0, slash)}</span>}
        </span>
        <span className="flex-1" />
        {!folder && (
          <div
            role="radiogroup"
            aria-label={t("history.view")}
            className="flex rounded-ui bg-bg-2 p-0.5"
          >
            {(["history", "blame"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                className={`h-6 rounded-[4px] px-2 text-[0.885rem] ${
                  mode === m ? "bg-bg-4 text-fg-0" : "text-fg-2 hover:text-fg-0"
                }`}
                onClick={() => onChange({ ...target, mode: m, rev: null })}
              >
                {t(`history.modes.${m}`)}
              </button>
            ))}
          </div>
        )}
        <Tip label={t("history.close")}>
          <button
            type="button"
            aria-label={t("history.close")}
            onClick={onClose}
            className="rounded-ui p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
          >
            <X size={16} />
          </button>
        </Tip>
      </div>
      {mode === "blame" && !folder ? (
        <BlameView
          key={`${target.rev?.sha ?? ""}:${path}`}
          repoPath={repoPath}
          path={target.rev?.path ?? path}
          rev={target.rev?.sha ?? null}
          onRev={(rev) => onChange({ ...target, rev })}
          onJump={onJump}
        />
      ) : (
        <HistoryList
          repoPath={repoPath}
          path={path}
          folder={folder}
          onJump={onJump}
          onBlame={(sha, file) => onChange({ ...target, mode: "blame", rev: { sha, path: file } })}
          onClose={onClose}
        />
      )}
    </div>
  );
}

function HistoryList({
  repoPath,
  path,
  folder,
  onJump,
  onBlame,
  onClose,
}: {
  repoPath: string;
  path: string;
  folder: boolean;
  onJump: (sha: string) => void;
  onBlame: (sha: string, file: string) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const errorMessage = useErrorMessage();
  const now = useNow();
  const query = useInfiniteQuery({
    queryKey: ["history", repoPath, path, folder],
    queryFn: async ({ pageParam }) =>
      unwrap(
        await (await getBackend()).commands.fileHistory(repoPath, path, folder, pageParam, PAGE),
      ),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => (last.length === PAGE ? pages.length * PAGE : undefined),
  });
  const entries = useMemo(() => query.data?.pages.flat() ?? [], [query.data]);
  const [selected, setSelected] = useState<string | null>(null);
  const [fileIndex, setFileIndex] = useState(0);
  const entry = entries.find((e) => e.sha === selected) ?? entries[0];
  const file = entry?.files[Math.min(fileIndex, entry.files.length - 1)];

  const select = (e: HistoryEntry) => {
    setSelected(e.sha);
    setFileIndex(0);
  };
  const move = (delta: number) => {
    const i = entries.findIndex((e) => e.sha === entry?.sha);
    const next = entries[i + delta];
    if (next) {
      select(next);
      document
        .querySelector(`[data-history-sha="${next.sha}"]`)
        ?.scrollIntoView({ block: "nearest" });
    }
  };

  if (query.isError) return <div className="p-6 text-danger">{errorMessage(query.error)}</div>;
  if (query.isPending)
    return (
      <div className="space-y-3 p-4">
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-8" />
        ))}
      </div>
    );
  if (entries.length === 0)
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-fg-2">
        {t(folder ? "history.emptyFolder" : "history.empty")}
      </div>
    );

  return (
    <div className="flex min-h-0 flex-1">
      <ul
        role="listbox"
        aria-label={t(folder ? "history.folderTitle" : "history.title")}
        tabIndex={0}
        className="w-80 shrink-0 overflow-auto border-r border-line py-1 outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] focus-visible:ring-inset"
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            move(e.key === "ArrowDown" ? 1 : -1);
          }
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (
            el.scrollTop + el.clientHeight > el.scrollHeight - 200 &&
            query.hasNextPage &&
            !query.isFetchingNextPage
          )
            void query.fetchNextPage();
        }}
      >
        {entries.map((e) => {
          const renamed = !folder ? e.files.find((f) => f.oldPath) : undefined;
          const active = e.sha === entry?.sha;
          return (
            <li
              key={e.sha}
              role="option"
              aria-selected={active}
              data-history-sha={e.sha}
              onClick={() => select(e)}
              className={`mx-1 cursor-default rounded-ui px-2.5 py-1.5 ${
                active ? "bg-bg-3" : "hover:bg-bg-2"
              }`}
            >
              <div className="truncate text-fg-0" title={e.summary}>
                {e.summary}
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 text-[0.846rem] text-fg-2">
                <span className="min-w-0 truncate">{e.authorName}</span>
                <span className="shrink-0">·</span>
                <span className="shrink-0">
                  {relativeTime(t, e.authorTime * 1000, now, i18n.language)}
                </span>
                <span className="flex-1" />
                <span className="shrink-0 font-mono text-fg-3">{short(e.sha)}</span>
              </div>
              {renamed?.oldPath && (
                <div
                  className="mt-0.5 truncate text-[0.846rem] text-warning"
                  title={renamed.oldPath}
                >
                  {t("history.renamedFrom", { path: renamed.oldPath })}
                </div>
              )}
              {folder && (
                <div className="mt-0.5 text-[0.846rem] text-fg-3">
                  {t("history.files", { count: e.files.length })}
                </div>
              )}
            </li>
          );
        })}
        {query.isFetchingNextPage && <Skeleton className="mx-3 my-2 h-8" />}
      </ul>
      <div className="flex min-w-0 flex-1 flex-col">
        {entry && (
          <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-3 py-1">
            <GitCommitVertical size={15} className="shrink-0 text-fg-2" />
            <span className="min-w-0 flex-1 truncate font-medium" title={entry.summary}>
              {entry.summary}
            </span>
            <Button size="sm" variant="ghost" onClick={() => onJump(entry.sha)}>
              {t("history.showInGraph")}
            </Button>
            {file && file.status !== "deleted" && (
              <Button size="sm" variant="ghost" onClick={() => onBlame(entry.sha, file.path)}>
                <ScanText size={13} />
                {t("history.blameHere")}
              </Button>
            )}
          </div>
        )}
        {entry && entry.files.length > 1 && (
          <div className="flex shrink-0 flex-wrap gap-1 border-b border-line px-2 py-1.5">
            {entry.files.map((f, i) => (
              <button
                key={f.path}
                type="button"
                aria-pressed={file === f}
                onClick={() => setFileIndex(i)}
                title={f.path}
                className={`flex h-6 max-w-64 items-center gap-1.5 rounded-[4px] px-2 text-[0.846rem] ${
                  file === f ? "bg-bg-3 text-fg-0" : "text-fg-2 hover:bg-bg-2 hover:text-fg-0"
                }`}
              >
                <StatusBadge status={f.status} />
                <span className="truncate">{f.path.split("/").pop()}</span>
              </button>
            ))}
          </div>
        )}
        <div className="min-h-0 flex-1">
          {entry && file ? (
            <Suspense fallback={<div className="h-full bg-bg-1" />}>
              <DiffView
                key={`${entry.sha}:${file.path}`}
                repoPath={repoPath}
                file={{
                  path: file.path,
                  oldPath: file.oldPath,
                  status: file.status,
                  target: { kind: "commit", sha: entry.sha },
                }}
                onClose={onClose}
              />
            </Suspense>
          ) : (
            <div className="flex h-full items-center justify-center p-6 text-fg-2">
              {t("history.noChange")}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const ROW = 20;

function BlameView({
  repoPath,
  path,
  rev,
  onRev,
  onJump,
}: {
  repoPath: string;
  path: string;
  rev: string | null;
  onRev: (rev: { sha: string; path: string } | null) => void;
  onJump: (sha: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const errorMessage = useErrorMessage();
  const now = useNow();
  const theme = useUi((s) => s.theme);
  const query = useQuery({
    queryKey: ["blame", repoPath, path, rev],
    queryFn: async () => unwrap(await (await getBackend()).commands.blameFile(repoPath, path, rev)),
    staleTime: rev ? Infinity : 0,
    retry: false,
  });
  const blame = query.data;
  const html = useColorized(blame, path, theme);
  const ages = useMemo(() => (blame ? ageOf(blame.commits) : []), [blame]);
  const blocks = useMemo(() => (blame ? blameBlocks(blame.lines) : []), [blame]);
  const blockAt = useMemo(() => {
    const at: number[] = [];
    blocks.forEach((b, k) => {
      for (let i = 0; i < b.count; i++) at.push(k);
    });
    return at;
  }, [blocks]);
  const [picked, setPicked] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 800 });

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setView({ top: el.scrollTop, height: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [blame]);

  if (query.isError) return <div className="p-6 text-danger">{errorMessage(query.error)}</div>;
  if (!blame)
    return (
      <div className="space-y-2 p-4">
        {Array.from({ length: 12 }, (_, i) => (
          <Skeleton key={i} className="h-4" />
        ))}
      </div>
    );
  if (blame.binary)
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-fg-2">
        {t("history.binary")}
      </div>
    );

  const lines = blame.text.split("\n");
  const commit = picked !== null ? blame.commits[picked] : undefined;
  const first = Math.max(0, Math.floor(view.top / ROW) - 20);
  const last = Math.min(lines.length, Math.ceil((view.top + view.height) / ROW) + 20);
  const digits = String(lines.length).length;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {(rev || commit) && (
        <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-3 py-1 text-[0.923rem]">
          {rev && (
            <>
              <Button size="sm" variant="ghost" onClick={() => onRev(null)}>
                <ArrowLeft size={13} />
                {t("history.backToWorkingTree")}
              </Button>
              <span className="text-fg-2">
                {rev.endsWith("^")
                  ? t("history.before", { sha: short(rev) })
                  : t("history.at", { sha: short(rev) })}
              </span>
            </>
          )}
          <span className="flex-1" />
          {commit && !commit.uncommitted && (
            <>
              <span className="min-w-0 truncate" title={commit.summary}>
                <span className="font-mono text-fg-3">{short(commit.sha)}</span> {commit.summary}
              </span>
              <Button size="sm" variant="ghost" onClick={() => onJump(commit.sha)}>
                {t("history.showInGraph")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onRev({ sha: `${commit.sha}^`, path: commit.path })}
              >
                {t("history.blameParent")}
              </Button>
            </>
          )}
        </div>
      )}
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-auto font-mono text-[0.923rem] [font-variant-ligatures:none]"
        onScroll={(e) =>
          setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })
        }
        data-testid="blame"
      >
        <div className="relative min-w-max" style={{ height: lines.length * ROW }}>
          {lines.slice(first, last).map((text, k) => {
            const i = first + k;
            const c = blame.lines[i] ?? 0;
            const info = blame.commits[c];
            const block = blocks[blockAt[i] ?? 0];
            const start = block?.start === i;
            const isPicked = picked === c;
            const label = info?.uncommitted ? t("history.uncommitted") : info?.summary;
            return (
              <div
                key={i}
                className={`absolute right-0 left-0 flex ${isPicked ? "bg-bg-3" : ""}`}
                style={{ top: i * ROW, height: ROW, lineHeight: `${ROW}px` }}
              >
                <button
                  type="button"
                  onClick={() => setPicked(isPicked ? null : c)}
                  title={
                    info
                      ? `${label}\n${info.authorName} · ${new Date(info.authorTime * 1000).toLocaleString(i18n.language)}${info.uncommitted ? "" : `\n${info.sha}`}`
                      : undefined
                  }
                  aria-label={start ? label : undefined}
                  tabIndex={start ? 0 : -1}
                  className={`sticky left-0 z-10 flex w-[22rem] shrink-0 items-center gap-2 pr-2 font-sans text-[0.846rem] ${
                    isPicked ? "bg-bg-3" : "bg-bg-1 hover:bg-bg-2"
                  } ${start && i > 0 ? "border-t border-line" : ""}`}
                >
                  <span
                    className="h-full w-1 shrink-0"
                    style={{ background: ageColor(ages[c] ?? 1) }}
                  />
                  {start && info && (
                    <>
                      <span
                        className={`min-w-0 flex-1 truncate text-left ${
                          info.uncommitted ? "text-fg-2 italic" : "text-fg-1"
                        }`}
                      >
                        {label}
                      </span>
                      <span className="max-w-20 shrink-0 truncate text-fg-2">
                        {info.uncommitted ? "" : info.authorName}
                      </span>
                      <span className="w-24 shrink-0 truncate text-right text-fg-3">
                        {relativeTime(t, info.authorTime * 1000, now, i18n.language)}
                      </span>
                    </>
                  )}
                </button>
                <span
                  className="shrink-0 pr-3 pl-2 text-right text-fg-3 select-none"
                  style={{ width: `${digits + 2}ch` }}
                >
                  {i + 1}
                </span>
                {html?.[i] !== undefined ? (
                  <span
                    className="pr-4 whitespace-pre"
                    // Monaco's colorizer escapes the file content.
                    dangerouslySetInnerHTML={{ __html: html[i] }}
                  />
                ) : (
                  <span className="pr-4 whitespace-pre">{text}</span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Syntax-colored HTML of each line, once Monaco has tokenized the file. */
function useColorized(
  blame: Blame | undefined,
  path: string,
  theme: "dark" | "light" | "high-contrast",
) {
  const [html, setHtml] = useState<{ key: Blame; lines: string[] } | null>(null);
  useEffect(() => {
    if (!blame || blame.binary) return;
    let live = true;
    applyTheme(theme);
    void monaco.editor.colorize(blame.text, languageFor(path), { tabSize: 4 }).then((out) => {
      if (live) setHtml({ key: blame, lines: out.split("<br/>") });
    });
    return () => {
      live = false;
    };
  }, [blame, path, theme]);
  return html && html.key === blame ? html.lines : null;
}
