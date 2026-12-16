import { useMemo, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  FileMinus,
  FilePlus,
  FileText,
  GripVertical,
  Layers,
  Plus,
  Redo2,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { Button, Skeleton } from "@arbor/ui";
import { getBackend, IpcFailure, unwrap, type ComposeUnit, type ComposedCommit } from "../../ipc";
import { useUi } from "../../app/store";
import { toast } from "../../components/Toaster";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import {
  addDraft,
  commit,
  drafts,
  editDraft,
  history,
  leftOut,
  moveDraft,
  moveUnit,
  problem,
  redo,
  removeDraft,
  toCreate,
  toPlan,
  undo,
  type Draft,
  type History,
} from "./plan";

const newOpId = () => `ai-compose-${Date.now().toString(36)}`;

interface Props {
  path: string;
  onClose: () => void;
}

/**
 * The commit composer: the uncommitted changes, cut into hunks and files, spread over
 * proposed commits. Changes are dragged between commits; what is left out stays uncommitted.
 */
export default function ComposeView({ path, onClose }: Props) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const qc = useQueryClient();
  const aiEnabled = useUi((s) => s.aiEnabled);
  const aiProvider = useUi((s) => s.aiProvider);
  const model = useUi((s) => s.aiTaskModels.commit || s.aiModel);
  const canPropose = aiEnabled && !!model;

  const changes = useQuery({
    queryKey: ["compose-changes", path],
    queryFn: async () => unwrap(await (await getBackend()).commands.composeChanges(path)),
    staleTime: Infinity,
    gcTime: 0,
  });
  const units = useMemo(() => changes.data?.units ?? [], [changes.data]);
  const byId = useMemo(() => new Map(units.map((u) => [u.id, u])), [units]);

  const [h, setH] = useState<History | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [proposing, setProposing] = useState<string | null>(null);
  const [streamed, setStreamed] = useState(0);
  const [creating, setCreating] = useState(false);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const all = useMemo(() => units.map((u) => u.id), [units]);
  // Until something changes: one commit holding everything.
  const initial = useMemo(
    () => history(drafts([{ summary: "", description: "", units: all }])),
    [all],
  );
  const shown = selected ?? all[0] ?? null;

  /** Asks the model for a plan; `null` when stopped or failed (failures are toasted). */
  const ask = async (): Promise<ComposedCommit[] | null> => {
    if (!changes.data || proposing) return null;
    const opId = newOpId();
    const backend = await getBackend();
    setProposing(opId);
    setStreamed(0);
    const unlisten = await backend.onAiText((e) => {
      if (e.opId === opId) setStreamed((n) => n + e.text.length);
    });
    try {
      return unwrap(
        await backend.commands.aiCompose(opId, path, aiProvider, model, changes.data.fingerprint),
      );
    } catch (e) {
      if (!(e instanceof IpcFailure && e.code === "cancelled"))
        toast.error(errorMessage(e), fixFor(e));
      return null;
    } finally {
      unlisten();
      setProposing(null);
    }
  };
  // Opening the composer asks the model for a first plan when it is set up.
  const first = useQuery({
    queryKey: ["compose-plan", path, changes.data?.fingerprint],
    queryFn: ask,
    enabled: !!changes.data && canPropose && units.length > 0,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const base = useMemo(
    () => (first.data ? history(drafts(first.data)) : initial),
    [first.data, initial],
  );
  const current = h ?? base;
  const plan = current.present;
  const out = leftOut(plan, all);
  const update = (next: Draft[], tag: string | null = null) =>
    setH((prev) => commit(prev ?? base, next, tag));
  const propose = async () => {
    const result = await ask();
    if (result) {
      setH((prev) => commit(prev ?? base, drafts(result)));
      setSelected(result[0]?.units[0] ?? null);
    }
  };

  const stop = () => {
    if (proposing) void getBackend().then((b) => b.commands.cancelOperation(proposing));
  };

  const create = async () => {
    if (!changes.data || problem(plan) || creating) return;
    setCreating(true);
    try {
      const outcome = unwrap(
        await (
          await getBackend()
        ).commands.composeCommits(path, changes.data.fingerprint, toPlan(plan)),
      );
      toast.success(t("compose.created", { count: outcome.commits.length }));
      onClose();
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
    } finally {
      setCreating(false);
      await qc.invalidateQueries({ queryKey: ["status", path] });
      await qc.invalidateQueries({ queryKey: ["journal", path] });
      await qc.invalidateQueries({ queryKey: ["graph", path] });
    }
  };

  const onKey = (e: KeyboardEvent) => {
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    if (typing || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z") return;
    e.preventDefault();
    setH(e.shiftKey ? redo(current) : undo(current));
  };

  // Keyboard moves: Alt+Up / Alt+Down send the focused change to the previous / next commit
  // (below the last commit: left out).
  const shift = (unit: number, by: -1 | 1) => {
    const groups: (string | null)[] = [...plan.map((d) => d.key), null];
    const at = groups.indexOf(plan.find((d) => d.units.includes(unit))?.key ?? null);
    const to = groups[at + by];
    if (to === undefined) return;
    update(moveUnit(plan, unit, to));
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-unit="${unit}"]`)?.focus(),
    );
  };

  // Pointer-driven drag: HTML5 drag and drop does not reach the page on Windows, where the
  // window takes file drops itself.
  const [drag, setDrag] = useState<{ unit: number; x: number; y: number } | null>(null);
  const zoneAt = (x: number, y: number) => {
    const el = document.elementFromPoint(x, y);
    const zone = el?.closest<HTMLElement>("[data-drop]")?.dataset.drop;
    const chip = el?.closest<HTMLElement>("[data-unit]")?.dataset.unit;
    return { zone, before: chip === undefined ? null : Number(chip) };
  };
  const startDrag = (unit: number) => (e: PointerEvent) => {
    if (e.button !== 0) return;
    const [x0, y0] = [e.clientX, e.clientY];
    let moving = false;
    const onMove = (ev: globalThis.PointerEvent) => {
      if (!moving && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
      moving = true;
      setDrag({ unit, x: ev.clientX, y: ev.clientY });
      setDropTarget(zoneAt(ev.clientX, ev.clientY).zone ?? null);
    };
    const onUp = (ev: globalThis.PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDrag(null);
      setDropTarget(null);
      if (!moving) return;
      const { zone, before } = zoneAt(ev.clientX, ev.clientY);
      if (zone === undefined || before === unit) return;
      update(moveUnit(plan, unit, zone === "out" ? null : zone, before));
      setSelected(unit);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const chips = (list: number[]) =>
    list.map((id) => {
      const u = byId.get(id);
      return u ? (
        <UnitChip
          key={id}
          unit={u}
          selected={shown === id}
          onSelect={() => setSelected(id)}
          onPointerDown={startDrag(id)}
          onShift={(by) => shift(id, by)}
        />
      ) : null;
    });

  const blocked = problem(plan);
  const count = toCreate(plan).length;
  const preview = shown === null ? undefined : byId.get(shown);

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-bg-1"
      data-testid="compose-view"
      onKeyDown={onKey}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        <Layers size={15} className="text-fg-2" />
        <span className="shrink-0 font-medium whitespace-nowrap">{t("compose.title")}</span>
        <span className="min-w-0 truncate text-fg-2">{t("compose.hint")}</span>
        <span className="flex-1" />
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("compose.undo")}
          title={t("compose.undo")}
          disabled={current.past.length === 0}
          onClick={() => setH(undo(current))}
        >
          <Undo2 size={13} />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("compose.redo")}
          title={t("compose.redo")}
          disabled={current.future.length === 0}
          onClick={() => setH(redo(current))}
        >
          <Redo2 size={13} />
        </Button>
        {canPropose &&
          (proposing ? (
            <Button size="sm" variant="ghost" onClick={stop}>
              <Square size={12} />
              {t("compose.stop")}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              disabled={units.length === 0}
              title={t("compose.proposeHint", { model })}
              onClick={() => void propose()}
            >
              <Sparkles size={13} />
              {t("compose.propose")}
            </Button>
          ))}
        <Button size="sm" variant="ghost" onClick={onClose}>
          <X size={13} />
          {t("compose.cancel")}
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={blocked !== null || creating || proposing !== null}
          title={blocked ? t(`compose.blocked.${blocked}`) : undefined}
          onClick={() => void create()}
        >
          {t("compose.create", { count })}
        </Button>
      </div>

      {changes.isLoading ? (
        <div className="flex flex-col gap-2 p-4">
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
        </div>
      ) : changes.isError ? (
        <div className="p-4 text-danger">{errorMessage(changes.error)}</div>
      ) : units.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-fg-2">
          {t("compose.nothing")}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <div
            aria-busy={proposing !== null}
            className={`relative flex min-w-0 flex-[3] flex-col gap-2 overflow-y-auto p-3 ${
              proposing ? "[&>section]:pointer-events-none [&>section]:opacity-50" : ""
            }`}
          >
            {proposing && (
              <div className="flex items-center gap-2 rounded-md bg-bg-2 px-3 py-2 text-fg-1">
                <Sparkles size={13} className="animate-pulse text-accent" />
                {t("compose.proposing", { model, count: streamed })}
              </div>
            )}
            {plan.map((d, i) => (
              <section
                key={d.key}
                aria-label={t("compose.commitN", { n: i + 1 })}
                className={`rounded-md border bg-bg-2 ${
                  dropTarget === d.key ? "border-accent" : "border-border"
                }`}
                data-drop={d.key}
              >
                <div className="flex items-center gap-2 px-2 pt-2">
                  <span className="w-5 shrink-0 text-center text-fg-2 tabular-nums">{i + 1}</span>
                  <input
                    value={d.summary}
                    placeholder={t("compose.summary")}
                    aria-label={t("compose.summaryOf", { n: i + 1 })}
                    onChange={(e) =>
                      update(editDraft(plan, d.key, { summary: e.target.value }), `s:${d.key}`)
                    }
                    className={`h-7 min-w-0 flex-1 rounded-[6px] border bg-bg-1 px-2 outline-none focus:border-accent ${
                      d.units.length > 0 && !d.summary.trim() ? "border-warning" : "border-border"
                    }`}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t("compose.moveUp")}
                    title={t("compose.moveUp")}
                    disabled={i === 0}
                    onClick={() => update(moveDraft(plan, d.key, -1))}
                  >
                    <ArrowUp size={13} />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t("compose.moveDown")}
                    title={t("compose.moveDown")}
                    disabled={i === plan.length - 1}
                    onClick={() => update(moveDraft(plan, d.key, 1))}
                  >
                    <ArrowDown size={13} />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t("compose.remove")}
                    title={t("compose.remove")}
                    onClick={() => update(removeDraft(plan, d.key))}
                  >
                    <Trash2 size={13} />
                  </Button>
                </div>
                <textarea
                  value={d.description}
                  rows={1}
                  placeholder={t("compose.description")}
                  aria-label={t("compose.descriptionOf", { n: i + 1 })}
                  onChange={(e) =>
                    update(editDraft(plan, d.key, { description: e.target.value }), `d:${d.key}`)
                  }
                  className="mx-2 mt-1.5 ml-9 block w-[calc(100%-2.75rem)] resize-y rounded-[6px] border border-border bg-bg-1 px-2 py-1 text-fg-1 outline-none focus:border-accent"
                />
                <div className="flex min-h-10 flex-wrap gap-1.5 p-2 pl-9">
                  {d.units.length === 0 ? (
                    <span className="self-center text-fg-3 italic">{t("compose.dropHere")}</span>
                  ) : (
                    chips(d.units)
                  )}
                </div>
              </section>
            ))}
            <Button
              size="sm"
              variant="ghost"
              className="self-start"
              onClick={() => update(addDraft(plan))}
            >
              <Plus size={13} />
              {t("compose.add")}
            </Button>
            <section
              aria-label={t("compose.leftOut")}
              className={`rounded-md border border-dashed ${
                dropTarget === "out" ? "border-accent" : "border-border"
              }`}
              data-drop="out"
            >
              <div className="px-3 pt-2 font-medium text-fg-1">
                {t("compose.leftOut")}{" "}
                <span className="font-normal text-fg-2">{t("compose.leftOutHint")}</span>
              </div>
              <div className="flex min-h-10 flex-wrap gap-1.5 p-2">
                {out.length === 0 ? (
                  <span className="self-center px-1 text-fg-3 italic">{t("compose.allIn")}</span>
                ) : (
                  chips(out)
                )}
              </div>
            </section>
          </div>
          <UnitPreview unit={preview} />
          {drag && byId.get(drag.unit) && (
            <div
              className="pointer-events-none fixed z-50 rounded-[6px] border border-accent bg-bg-2 px-2 py-1 shadow-lg"
              style={{ left: drag.x + 10, top: drag.y + 10 }}
            >
              {byId.get(drag.unit)?.path.split("/").pop()}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const statusIcon = { added: FilePlus, deleted: FileMinus } as const;

function UnitChip({
  unit,
  selected,
  onSelect,
  onPointerDown,
  onShift,
}: {
  unit: ComposeUnit;
  selected: boolean;
  onSelect: () => void;
  onPointerDown: (e: PointerEvent) => void;
  onShift: (by: -1 | 1) => void;
}) {
  const { t } = useTranslation();
  const Icon =
    unit.status === "added" || unit.status === "deleted" ? statusIcon[unit.status] : FileText;
  const name = unit.path.split("/").pop() ?? unit.path;
  const where = unit.hunk
    ? unit.header.replace(/^@@[^@]*@@\s*/, "") || t("compose.lines", { line: lineOf(unit.header) })
    : t(`compose.status.${unit.status}`);
  return (
    <button
      type="button"
      data-unit={unit.id}
      title={`${unit.path}\n${t("compose.keys")}`}
      onClick={onSelect}
      onFocus={onSelect}
      onPointerDown={onPointerDown}
      onKeyDown={(e) => {
        if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
        e.preventDefault();
        onShift(e.key === "ArrowUp" ? -1 : 1);
      }}
      className={`flex max-w-80 cursor-grab touch-none items-center select-none gap-1.5 rounded-[6px] border px-1.5 py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent active:cursor-grabbing ${
        selected ? "border-accent bg-accent-soft" : "border-border bg-bg-1 hover:bg-bg-3"
      }`}
    >
      <GripVertical size={12} className="shrink-0 text-fg-3" />
      <Icon size={13} className="shrink-0 text-fg-2" />
      <span className="shrink-0 font-medium">{name}</span>
      <span className="min-w-0 truncate text-fg-2">{where}</span>
      {(unit.added > 0 || unit.removed > 0) && (
        <span className="shrink-0 text-[0.846rem] tabular-nums">
          {unit.added > 0 && <span className="text-success">+{unit.added}</span>}
          {unit.removed > 0 && <span className="ml-1 text-danger">−{unit.removed}</span>}
        </span>
      )}
    </button>
  );
}

const lineOf = (header: string) => /\+(\d+)/.exec(header)?.[1] ?? "?";

function UnitPreview({ unit }: { unit: ComposeUnit | undefined }) {
  const { t } = useTranslation();
  return (
    <div className="flex min-w-0 flex-[2] flex-col border-l border-border">
      {unit ? (
        <>
          <div className="shrink-0 truncate border-b border-border px-3 py-2">
            <span className="font-medium">{unit.path}</span>
            {unit.oldPath && <span className="text-fg-2"> ← {unit.oldPath}</span>}
            {unit.hunk && <div className="truncate font-mono text-fg-2">{unit.header}</div>}
          </div>
          <div className="min-h-0 flex-1 overflow-auto py-1 font-mono text-[0.923rem]">
            {unit.lines.length === 0 ? (
              <div className="px-3 font-sans text-fg-2 italic">
                {t(`compose.noPreview.${unit.status}`)}
              </div>
            ) : (
              unit.lines.map((l, i) => (
                <div
                  key={i}
                  className={`px-3 whitespace-pre ${
                    l.startsWith("+")
                      ? "bg-[color-mix(in_srgb,var(--success)_12%,transparent)]"
                      : l.startsWith("-")
                        ? "bg-[color-mix(in_srgb,var(--danger)_12%,transparent)]"
                        : "text-fg-2"
                  }`}
                >
                  {l || " "}
                </div>
              ))
            )}
          </div>
        </>
      ) : (
        <div className="flex flex-1 items-center justify-center text-fg-2">{t("compose.pick")}</div>
      )}
    </div>
  );
}
