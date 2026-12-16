import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { Plus, SquareTerminal, X, ChevronDown } from "lucide-react";
import { useUi } from "../../app/store";
import { Tip } from "../../components/Tip";
import {
  activeSession,
  closeSession,
  createSession,
  getVersion,
  insertText,
  refreshThemes,
  sessionsOf,
  setActive,
  setRepoHooks,
  subscribe,
} from "./sessions";
import { INSERT_PATH_EVENT } from "./fileDrag";
import { quotePath, shellFamily } from "./line";
import { toast } from "../../components/Toaster";

export interface TerminalPanelProps {
  repo: string;
  /** Called after a git command typed in the terminal finished. */
  onGitCommand: () => void;
  branches: () => readonly string[];
}

/** The integrated terminal: shell tabs of the repository, under the graph. */
export default function TerminalPanel({ repo, onGitCommand, branches }: TerminalPanelProps) {
  const { t } = useTranslation();
  useSyncExternalStore(subscribe, getVersion);
  const height = useUi((s) => s.terminal.height);
  const setHeight = useUi((s) => s.setTerminalHeight);
  const toggle = useUi((s) => s.toggleTerminal);
  const shell = useUi((s) => s.terminalShell);
  const theme = useUi((s) => s.theme);
  const body = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);
  const list = sessionsOf(repo);
  const current = activeSession(repo);
  // Closing the last terminal hides the panel rather than starting a new shell.
  const close = (key: string) => {
    if (list.length === 1) toggle(false);
    closeSession(key);
  };

  // Latest callbacks, read by sessions when a git command ends or Tab is pressed.
  useEffect(() => setRepoHooks(repo, { onGitCommand, branches }));

  // A first shell when the panel opens on a repository without one.
  const starting = useRef(false);
  useEffect(() => {
    if (list.length || starting.current) return;
    starting.current = true;
    void createSession(repo, repo, shell || null).finally(() => (starting.current = false));
  }, [list.length, repo, shell]);

  // Show the current session's terminal, sized to the panel.
  useEffect(() => {
    const el = body.current;
    if (!el || !current) return;
    el.replaceChildren(current.host);
    const fit = () => {
      if (el.offsetWidth > 0 && el.offsetHeight > 0) current.fit.fit();
    };
    fit();
    current.term.focus();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [current]);

  // Files dragged from the file lists insert their path.
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const onDrop = (e: Event) => {
      const path = (e as CustomEvent<string>).detail;
      const session = activeSession(repo);
      const windows = /win/i.test(navigator.userAgent);
      const quoted = quotePath(path, shellFamily(session?.shell ?? "", windows));
      if (quoted) insertText(repo, `${quoted} `);
      else toast.error(t("terminal.unsafePath"));
    };
    el.addEventListener(INSERT_PATH_EVENT, onDrop);
    return () => el.removeEventListener(INSERT_PATH_EVENT, onDrop);
  }, [repo, t]);

  useEffect(() => {
    // Wait for the theme class to apply before reading the colours.
    const id = requestAnimationFrame(refreshThemes);
    return () => cancelAnimationFrame(id);
  }, [theme]);

  const onSplitter = (e: PointerEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = height;
    const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
    const max = Math.max(160, window.innerHeight / zoom - 220);
    const move = (ev: globalThis.PointerEvent) =>
      setHeight(Math.round(Math.max(110, Math.min(max, startH - (ev.clientY - startY) / zoom))));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div
      className="flex shrink-0 flex-col bg-bg-1"
      style={{ height }}
      data-testid="terminal-panel"
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        className="h-1 shrink-0 cursor-row-resize bg-bg-0 transition-colors hover:bg-accent"
        onPointerDown={onSplitter}
      />
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-line px-2">
        <SquareTerminal size={14} className="mr-1 text-fg-2" />
        <div
          role="tablist"
          aria-label={t("terminal.tabs")}
          className="flex min-w-0 items-center gap-0.5 overflow-x-auto"
        >
          {list.map((s, index) => (
            <div
              key={s.key}
              role="tab"
              aria-selected={s === current}
              // One tab stop; the arrows move between terminals, Delete closes one.
              tabIndex={s === current ? 0 : -1}
              data-term-tab={index}
              onKeyDown={(e) => {
                const to =
                  e.key === "ArrowRight"
                    ? (index + 1) % list.length
                    : e.key === "ArrowLeft"
                      ? (index - 1 + list.length) % list.length
                      : null;
                const next = to === null ? undefined : list[to];
                if (next) {
                  e.preventDefault();
                  setActive(repo, next.key);
                  e.currentTarget.parentElement
                    ?.querySelector<HTMLElement>(`[data-term-tab="${to}"]`)
                    ?.focus();
                } else if (e.key === "Delete") {
                  e.preventDefault();
                  close(s.key);
                }
              }}
              className={`group flex h-6 shrink-0 cursor-default items-center gap-1 rounded-ui pr-1 pl-2 ${
                s === current ? "bg-bg-3 text-fg-0" : "text-fg-2 hover:bg-bg-2"
              } ${s.exited ? "italic" : ""}`}
              onClick={() => setActive(repo, s.key)}
              onAuxClick={(e) => e.button === 1 && close(s.key)}
            >
              <span className="max-w-48 truncate" title={s.label ?? undefined}>
                {s.label ?? t("terminal.tab", { n: s.index })}
              </span>
              {/* A pointer target inside the tab; the keyboard closes with Delete. */}
              <span
                aria-hidden
                title={t("terminal.closeTab")}
                className="rounded p-0.5 opacity-0 group-hover:opacity-100 hover:bg-bg-4"
                onClick={(e) => {
                  e.stopPropagation();
                  close(s.key);
                }}
              >
                <X size={12} />
              </span>
            </div>
          ))}
        </div>
        <div className="flex min-w-0 flex-1 items-center">
          <Tip label={t("terminal.new")}>
            <button
              aria-label={t("terminal.new")}
              className="rounded-ui p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
              onClick={() => void createSession(repo, repo, shell || null)}
            >
              <Plus size={14} />
            </button>
          </Tip>
        </div>
        <Tip label={`${t("terminal.hide")} (Alt+T)`}>
          <button
            aria-label={t("terminal.hide")}
            className="rounded-ui p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
            onClick={() => toggle(false)}
          >
            <ChevronDown size={14} />
          </button>
        </Tip>
      </div>
      <div
        ref={body}
        data-terminal-drop
        // Focus shows as a bar on the left: dimming the unfocused terminal would take its
        // text under AA contrast.
        className={`min-h-0 flex-1 py-1 pl-2 ring-accent ring-inset data-[drop-over]:ring-2 ${
          focused ? "shadow-[inset_2px_0_0_var(--focus)]" : ""
        }`}
      />
    </div>
  );
}
