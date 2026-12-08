import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AlertTriangle, GitMerge, GripVertical, ListRestart, Pencil, X } from "lucide-react";
import { Button, Kbd, Skeleton } from "@arbor/ui";
import { getBackend, unwrap, type PlanCommit, type RebaseAction, type RebaseStep } from "../../ipc";
import { promptDialog } from "../../components/Prompt";
import { buildGroups, buildSteps, type EditorItem } from "./plan";

const ROW = 36;
const ACTIONS: { action: RebaseAction; key: string }[] = [
  { action: "pick", key: "P" },
  { action: "reword", key: "R" },
  { action: "squash", key: "S" },
  { action: "fixup", key: "F" },
  { action: "drop", key: "D" },
];

const actionTone: Record<RebaseAction, string> = {
  pick: "text-fg-1",
  reword: "text-accent",
  squash: "text-warning",
  fixup: "text-warning",
  drop: "text-danger",
};

const fresh = (commits: PlanCommit[]): EditorItem[] =>
  commits.map((c) => ({ ...c, action: "pick", edited: null }));

/** Splits a message into its summary line and the description below it. */
const splitMessage = (message: string) => {
  const [summary = "", ...rest] = message.split("\n");
  return { summary, body: rest.join("\n").trim() };
};

interface Props {
  path: string;
  /** Revision the commits are replayed on (a sha or a branch name). */
  onto: string;
  /** How to show `onto` (a branch name or a short sha). */
  ontoLabel: string;
  onClose: () => void;
  /** Runs the plan; resolves `true` unless it failed. */
  onStart: (branch: string, steps: RebaseStep[]) => Promise<boolean>;
}

/**
 * Visual interactive rebase: the commits of `onto..HEAD`, newest on top, each with an action
 * (pick, reword, squash, fixup, drop), reordered by dragging or Alt+Up/Down, and a live
 * preview of the resulting history.
 */
export function RebaseEditor({ path, onto, ontoLabel, onClose, onStart }: Props) {
  const { t } = useTranslation();
  const plan = useQuery({
    queryKey: ["rebase-plan", path, onto],
    queryFn: async () => unwrap(await (await getBackend()).commands.rebasePlan(path, onto)),
    staleTime: 0,
    gcTime: 0,
  });
  // `null` until the user changes something: the plan as loaded.
  const [edits, setEdits] = useState<EditorItem[] | null>(null);
  const initial = useMemo(() => fresh(plan.data?.commits ?? []), [plan.data]);
  const items = edits ?? initial;
  const setItems = (fn: (list: EditorItem[]) => EditorItem[]) => setEdits((e) => fn(e ?? initial));
  const [focus, setFocus] = useState(0);
  const [running, setRunning] = useState(false);
  const [drag, setDrag] = useState<{ from: number; over: number; dy: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const groups = useMemo(() => buildGroups(items), [items]);
  const dirty =
    !!plan.data &&
    items.some(
      (it, i) => it.action !== "pick" || it.edited !== null || it.sha !== plan.data.commits[i]?.sha,
    );
  const blocked = !!plan.data && plan.data.merges.length > 0;
  const branch = plan.data?.branch ?? "HEAD";

  const update = (i: number, patch: Partial<EditorItem>) =>
    setItems((list) => list.map((it, j) => (j === i ? { ...it, ...patch } : it)));

  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) return;
    setItems((list) => {
      const next = [...list];
      const [it] = next.splice(from, 1);
      if (it) next.splice(to, 0, it);
      return next;
    });
    setFocus(to);
  };

  /** Edits the message of the group that `i` starts (its pick or reword commit). */
  const editMessage = async (i: number, current: string) => {
    const item = items[i];
    if (!item) return false;
    const { summary, body } = splitMessage(current);
    const r = await promptDialog({
      title: t("rebaseEditor.messageTitle", { sha: item.sha.slice(0, 7) }),
      label: t("rebaseEditor.summary"),
      initial: summary,
      confirm: t("rebaseEditor.saveMessage"),
      secondary: { label: t("rebaseEditor.description"), initial: body },
    });
    listRef.current?.focus();
    if (!r) return false;
    const message = r.secondary ? `${r.value}\n\n${r.secondary}` : r.value;
    update(i, { edited: message === item.message ? null : message });
    return true;
  };

  const setAction = async (i: number, action: RebaseAction) => {
    const item = items[i];
    if (!item || blocked) return;
    if (action === "reword") {
      const group = groups.list.find((g) => g.base === i);
      const ok = await editMessage(i, item.edited ?? group?.message ?? item.message);
      if (!ok) return;
    }
    update(i, { action, ...(action === "pick" ? { edited: null } : {}) });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (blocked || running || items.length === 0) return;
    const key = e.key.toLowerCase();
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const to = focus + (e.key === "ArrowUp" ? -1 : 1);
      if (e.altKey) move(focus, to);
      else setFocus(Math.max(0, Math.min(items.length - 1, to)));
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const picked = ACTIONS.find((a) => a.key.toLowerCase() === key);
    if (picked) {
      e.preventDefault();
      void setAction(focus, picked.action);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      void setAction(focus, "drop");
    }
  };

  const onPointerDown = (e: PointerEvent, i: number) => {
    if (e.button !== 0 || blocked || running) return;
    if ((e.target as HTMLElement).closest("button")) return;
    setFocus(i);
    const startY = e.clientY;
    let started = false;
    let over = i;
    const onMove = (ev: globalThis.PointerEvent) => {
      const dy = ev.clientY - startY;
      if (!started && Math.abs(dy) < 4) return;
      started = true;
      over = Math.max(0, Math.min(items.length - 1, i + Math.round(dy / ROW)));
      setDrag({ from: i, over, dy });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDrag(null);
      if (started) move(i, over);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  /** Vertical offset of row `i` while another row is dragged over it. */
  const shift = (i: number) => {
    if (!drag || i === drag.from) return 0;
    if (drag.from < drag.over && i > drag.from && i <= drag.over) return -ROW;
    if (drag.from > drag.over && i < drag.from && i >= drag.over) return ROW;
    return 0;
  };

  const start = async () => {
    if (!plan.data || groups.error || running) return;
    setRunning(true);
    const done = await onStart(branch, buildSteps(items, groups));
    setRunning(false);
    if (done) onClose();
  };

  return (
    <div className="flex h-full flex-col bg-bg-1" data-testid="rebase-editor">
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-line px-4">
        <ListRestart size={16} className="text-accent" />
        <h2 className="min-w-0 flex-1 truncate font-semibold">
          {t("rebaseEditor.title", { branch, onto: ontoLabel })}
        </h2>
        <span className="hidden items-center gap-1 text-[0.846rem] text-fg-2 lg:flex">
          {ACTIONS.map((a) => (
            <Kbd key={a.key}>{a.key}</Kbd>
          ))}
          <span className="ml-1">{t("rebaseEditor.keysHint")}</span>
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label={t("rebaseEditor.cancel")}
          className="rounded-ui p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
        >
          <X size={16} />
        </button>
      </div>

      {plan.isError ? (
        <div className="p-6 text-danger">{String(plan.error)}</div>
      ) : !plan.data ? (
        <div className="space-y-2 p-4">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-7" />
          ))}
        </div>
      ) : plan.data.commits.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-fg-2">
          {t("rebaseEditor.nothing", { branch, onto: ontoLabel })}
        </div>
      ) : (
        <>
          {blocked && (
            <div className="flex items-start gap-2 border-b border-line bg-bg-2 px-4 py-2.5 text-warning">
              <GitMerge size={15} className="mt-0.5 shrink-0" />
              <span>{t("rebaseEditor.merges", { count: plan.data.merges.length })}</span>
            </div>
          )}
          <div className="flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-[3] flex-col">
              <div className="px-4 pt-3 pb-1.5 text-[0.846rem] font-medium tracking-wide text-fg-2 uppercase">
                {t("rebaseEditor.commits", { count: items.length })}
              </div>
              <div
                ref={listRef}
                tabIndex={0}
                role="listbox"
                aria-label={t("rebaseEditor.commits", { count: items.length })}
                aria-activedescendant={items[focus] ? `rebase-${items[focus].sha}` : undefined}
                onKeyDown={onKeyDown}
                className="relative min-h-0 flex-1 overflow-auto px-2 pb-3"
                style={{ outlineOffset: -2 }}
              >
                {items.map((it, i) => {
                  const dragging = drag?.from === i;
                  const merge = plan.data?.merges.includes(it.sha);
                  const squashed = it.action === "squash" || it.action === "fixup";
                  return (
                    <div
                      key={it.sha}
                      id={`rebase-${it.sha}`}
                      role="option"
                      aria-selected={focus === i}
                      onPointerDown={(e) => onPointerDown(e, i)}
                      style={{
                        height: ROW,
                        transform: `translateY(${dragging ? drag.dy : shift(i)}px)`,
                        transition: dragging ? "none" : "transform 150ms ease",
                      }}
                      className={`relative flex items-center gap-2 rounded-ui pr-2 select-none ${
                        dragging
                          ? "z-10 bg-bg-3 shadow-ui"
                          : focus === i
                            ? "bg-bg-3"
                            : "hover:bg-bg-2"
                      } ${blocked ? "" : "cursor-grab"} ${squashed ? "pl-6" : "pl-1"}`}
                    >
                      <GripVertical size={14} className="shrink-0 text-fg-3" />
                      <div className="flex shrink-0 gap-0.5" role="group">
                        {ACTIONS.map((a) => (
                          <button
                            key={a.action}
                            type="button"
                            disabled={blocked || running}
                            title={t(`rebaseEditor.action.${a.action}`)}
                            aria-pressed={it.action === a.action}
                            onClick={() => {
                              setFocus(i);
                              void setAction(i, a.action);
                            }}
                            className={`h-6 w-6 rounded-[4px] font-mono text-[0.846rem] font-semibold transition-colors ${
                              it.action === a.action
                                ? `bg-bg-4 ${actionTone[a.action]}`
                                : "text-fg-3 hover:bg-bg-4 hover:text-fg-1"
                            }`}
                          >
                            {a.key}
                          </button>
                        ))}
                      </div>
                      <span className="w-14 shrink-0 font-mono text-[0.846rem] text-fg-2">
                        {it.sha.slice(0, 7)}
                      </span>
                      <span
                        className={`min-w-0 flex-1 truncate ${
                          it.action === "drop" ? "text-fg-3 line-through" : ""
                        }`}
                      >
                        {it.edited ? splitMessage(it.edited).summary : it.summary}
                      </span>
                      {merge && <GitMerge size={13} className="shrink-0 text-warning" />}
                      {it.action === "reword" && (
                        <button
                          type="button"
                          title={t("rebaseEditor.editMessage")}
                          onClick={() => void editMessage(i, it.edited ?? it.message)}
                          className="rounded-[4px] p-1 text-fg-2 hover:bg-bg-4 hover:text-fg-0"
                        >
                          <Pencil size={12} />
                        </button>
                      )}
                      <span className="w-28 min-w-0 shrink-[3] truncate text-right text-[0.846rem] text-fg-2">
                        {it.author}
                      </span>
                    </div>
                  );
                })}
                <div
                  className="flex items-center gap-2 pl-7 text-[0.846rem] text-fg-2"
                  style={{ height: ROW }}
                >
                  {t("rebaseEditor.onto", { onto: ontoLabel })}
                </div>
              </div>
            </div>

            <ResultPreview
              items={items}
              groups={groups}
              ontoLabel={ontoLabel}
              disabled={blocked || running}
              onEdit={(base, message) => void editMessage(base, message)}
            />
          </div>
        </>
      )}

      <div className="flex shrink-0 items-center gap-2 border-t border-line bg-bg-2 px-4 py-2.5">
        {groups.error && (
          <span className="flex min-w-0 items-center gap-1.5 truncate text-danger">
            <AlertTriangle size={14} className="shrink-0" />
            {t("rebaseEditor.leadingSquash")}
          </span>
        )}
        <span className="flex-1" />
        <Button variant="ghost" disabled={!dirty || running} onClick={() => setEdits(null)}>
          {t("rebaseEditor.reset")}
        </Button>
        <Button onClick={onClose} disabled={running}>
          {t("rebaseEditor.cancel")}
        </Button>
        <Button
          variant="primary"
          disabled={
            !plan.data || plan.data.commits.length === 0 || blocked || !!groups.error || running
          }
          onClick={() => void start()}
        >
          {t("rebaseEditor.start")}
        </Button>
      </div>
    </div>
  );
}

/** The history the plan produces, newest on top, down to the `onto` commit. */
function ResultPreview({
  items,
  groups,
  ontoLabel,
  disabled,
  onEdit,
}: {
  items: EditorItem[];
  groups: ReturnType<typeof buildGroups>;
  ontoLabel: string;
  disabled: boolean;
  onEdit: (base: number, message: string) => void;
}) {
  const { t } = useTranslation();
  const dropped = items.filter((it) => it.action === "drop").length;
  const newest = [...groups.list].reverse();
  return (
    <div className="flex min-w-0 flex-[2] flex-col border-l border-line bg-bg-0/40">
      <div className="flex items-center gap-2 px-4 pt-3 pb-1.5 text-[0.846rem] font-medium tracking-wide text-fg-2 uppercase">
        <span className="flex-1">{t("rebaseEditor.result", { count: groups.list.length })}</span>
        {dropped > 0 && (
          <span className="normal-case text-danger">
            {t("rebaseEditor.dropped", { count: dropped })}
          </span>
        )}
      </div>
      <ol className="min-h-0 flex-1 overflow-auto px-4 pb-3" data-testid="rebase-result">
        {newest.map((g) => {
          const base = items[g.base];
          if (!base) return null;
          const { summary, body } = splitMessage(g.message);
          const squashCount = g.members.length - 1;
          return (
            <li key={base.sha} className="relative flex gap-3 pb-3">
              <span className="absolute top-3 bottom-0 left-[5px] w-0.5 bg-accent/60" />
              <span className="relative mt-1 h-3 w-3 shrink-0 rounded-full border-2 border-accent bg-bg-1" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="min-w-0 flex-1 truncate">{summary}</span>
                  {(squashCount > 0 || base.action === "reword") && (
                    <button
                      type="button"
                      disabled={disabled}
                      title={t("rebaseEditor.editMessage")}
                      onClick={() => onEdit(g.base, g.message)}
                      className="rounded-[4px] p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0 disabled:opacity-40"
                    >
                      <Pencil size={12} />
                    </button>
                  )}
                </div>
                <div className="mt-0.5 flex flex-wrap gap-1.5 text-[0.769rem]">
                  {g.edited && (
                    <span className="rounded-[4px] bg-accent-soft px-1.5 text-accent">
                      {t("rebaseEditor.reworded")}
                    </span>
                  )}
                  {squashCount > 0 && (
                    <span className="rounded-[4px] bg-bg-3 px-1.5 text-warning">
                      {t("rebaseEditor.squashed", { count: squashCount + 1 })}
                    </span>
                  )}
                </div>
                {squashCount > 0 && body && (
                  <pre className="mt-1 max-h-28 overflow-auto rounded-ui bg-bg-2 px-2 py-1.5 font-mono text-[0.769rem] whitespace-pre-wrap text-fg-2">
                    {body}
                  </pre>
                )}
              </div>
            </li>
          );
        })}
        <li className="flex items-center gap-3 text-fg-2">
          <span className="h-3 w-3 shrink-0 rounded-full bg-fg-3" />
          <span className="truncate">{ontoLabel}</span>
        </li>
      </ol>
    </div>
  );
}
