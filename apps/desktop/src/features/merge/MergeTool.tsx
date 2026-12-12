import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDownUp,
  Check,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  ExternalLink,
  FileWarning,
  GitMerge,
  Sparkles,
  X,
} from "lucide-react";
import { Button, Skeleton } from "@arbor/ui";
import { getBackend, unwrap, type ConflictFile, type MergeRegion } from "../../ipc";
import { useUi } from "../../app/store";
import { Tip } from "../../components/Tip";
import { confirmDialog } from "../../components/Prompt";
import { toast } from "../../components/Toaster";
import { useErrorMessage } from "../welcome/useRepoActions";
import { openConflictInTool, useDefaultTool } from "../tools/useExternalTools";
import type { RepoOps } from "../repo/useRepoOps";
import { applyTheme, languageFor, monaco } from "../diff/monaco";
import { AiWriteButton } from "../ai/AiWriteButton";
import { useAiWriter } from "../ai/useAiWriter";
import {
  buildOutput,
  conflictOutput,
  emptyChoice,
  finalText,
  hasPick,
  linesText,
  type Choice,
  type ConflictRegion,
} from "./resolution";

export interface SideLabels {
  ours: string;
  theirs: string;
}

interface Props {
  repoPath: string;
  file: string;
  /** Every file of the current conflicts, resolved or not. */
  files: { path: string; resolved: boolean }[];
  labels: SideLabels;
  ops: RepoOps;
  onSelect: (file: string) => void;
  onClose: () => void;
}

/**
 * The merge tool: the conflicted files, ours and theirs side by side (and the base on
 * demand) with a checkbox per conflict and per line, and the editable result below.
 */
export default function MergeTool(props: Props) {
  const { repoPath, file, files, onSelect, onClose } = props;
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const current = files.find((f) => f.path === file);
  const data = useQuery({
    queryKey: ["conflict", repoPath, file],
    queryFn: async () => unwrap(await (await getBackend()).commands.conflictFile(repoPath, file)),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    enabled: !current?.resolved,
  });
  const resolved = files.filter((f) => f.resolved).length;

  /** After settling `file`: the next file left, or close when none is. */
  const next = () => {
    const left = files.filter((f) => !f.resolved && f.path !== file);
    if (left[0]) onSelect(left[0].path);
    else {
      toast.success(t("mergeTool.allResolved"));
      onClose();
    }
  };

  return (
    <div className="flex h-full bg-bg-1" data-testid="merge-tool">
      <aside className="flex w-56 shrink-0 flex-col border-r border-line">
        <div className="flex h-11 items-center gap-2 border-b border-line px-3">
          <GitMerge size={15} className="text-warning" />
          <span className="flex-1 font-semibold">{t("mergeTool.title")}</span>
        </div>
        <div className="px-3 pt-2.5 pb-1.5">
          <div className="text-[0.846rem] text-fg-2" data-testid="merge-progress">
            {t("mergeTool.progress", { resolved, total: files.length })}
          </div>
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-bg-3">
            <div
              className="h-full rounded-full bg-success transition-[width] duration-200"
              style={{ width: `${files.length ? (resolved / files.length) * 100 : 0}%` }}
            />
          </div>
        </div>
        <ul className="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
          {files.map((f) => (
            <li key={f.path}>
              <button
                type="button"
                onClick={() => onSelect(f.path)}
                aria-current={f.path === file}
                className={`flex h-7 w-full items-center gap-1.5 rounded-ui px-2 text-left ${
                  f.path === file ? "bg-bg-3 text-fg-0" : "text-fg-1 hover:bg-bg-2"
                }`}
              >
                {f.resolved ? (
                  <Check size={13} className="shrink-0 text-success" />
                ) : (
                  <FileWarning size={13} className="shrink-0 text-warning" />
                )}
                <span className={`min-w-0 flex-1 truncate ${f.resolved ? "text-fg-2" : ""}`}>
                  {f.path.split("/").pop()}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        {current?.resolved ? (
          <Header path={file} onClose={onClose}>
            <span className="flex items-center gap-1.5 text-success">
              <Check size={14} />
              {t("mergeTool.fileResolved")}
            </span>
          </Header>
        ) : data.isError ? (
          <>
            <Header path={file} onClose={onClose} />
            <div className="p-6 text-danger">{errorMessage(data.error)}</div>
          </>
        ) : !data.data ? (
          <>
            <Header path={file} onClose={onClose} />
            <div className="space-y-2 p-4">
              {Array.from({ length: 8 }, (_, i) => (
                <Skeleton key={i} className="h-4" />
              ))}
            </div>
          </>
        ) : data.data.regions.length === 0 ? (
          <WholeFile {...props} conflict={data.data} onDone={next} />
        ) : (
          <Resolver key={file} {...props} conflict={data.data} onDone={next} />
        )}
      </div>
    </div>
  );
}

function Header({
  path,
  onClose,
  children,
}: {
  path: string;
  onClose: () => void;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3">
      <span className="min-w-16 shrink truncate font-mono text-[0.923rem]" title={path}>
        {path}
      </span>
      <span className="flex-1" />
      {children}
      <button
        type="button"
        onClick={onClose}
        aria-label={t("mergeTool.close")}
        className="rounded-ui p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
      >
        <X size={16} />
      </button>
    </div>
  );
}

/** Binary files and files deleted on one side: settled by keeping a side as a whole. */
function WholeFile({
  repoPath,
  file,
  labels,
  ops,
  onClose,
  conflict,
  onDone,
}: Props & { conflict: ConflictFile; onDone: () => void }) {
  const { t } = useTranslation();
  const tool = useDefaultTool("diff");
  const why = conflict.binary
    ? t("mergeTool.binary")
    : !conflict.hasOurs
      ? t("mergeTool.deletedOurs", { ...labels })
      : t("mergeTool.deletedTheirs", { ...labels });
  const take = async (side: "ours" | "theirs") => {
    if (await ops.takeConflictSide([file], side)) onDone();
  };
  const keepLabel = (has: boolean, name: string) =>
    has ? t("mergeTool.keepSide", { name }) : t("mergeTool.deleteSide", { name });
  return (
    <>
      <Header path={file} onClose={onClose} />
      <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
        <CircleAlert size={28} className="text-warning" />
        <p className="max-w-md text-fg-1">{why}</p>
        <div className="flex gap-2">
          <Button variant="primary" onClick={() => void take("ours")}>
            {keepLabel(conflict.hasOurs, labels.ours)}
          </Button>
          <Button variant="primary" onClick={() => void take("theirs")}>
            {keepLabel(conflict.hasTheirs, labels.theirs)}
          </Button>
        </div>
        {tool && conflict.hasOurs && !conflict.binary && (
          <Button variant="ghost" onClick={() => void openConflictInTool(repoPath, tool, file)}>
            <ExternalLink size={14} />
            {t("mergeTool.openIn", { name: tool.name })}
          </Button>
        )}
      </div>
    </>
  );
}

const conflictsOf = (regions: MergeRegion[]) =>
  regions.filter((r): r is ConflictRegion => r.kind === "conflict");

const outClass = "arbor-merge-out";
const outEmptyClass = "arbor-merge-out-empty";

function Resolver({
  repoPath,
  file,
  labels,
  ops,
  onClose,
  conflict,
  onDone,
}: Props & { conflict: ConflictFile; onDone: () => void }) {
  const { t } = useTranslation();
  const theme = useUi((s) => s.theme);
  const tool = useDefaultTool("diff");
  const regions = conflict.regions;
  const conflicts = useMemo(() => conflictsOf(regions), [regions]);
  const [choices, setChoices] = useState<Choice[]>(() => conflicts.map(emptyChoice));
  const [edited, setEdited] = useState<boolean[]>(() => conflicts.map(() => false));
  const [active, setActive] = useState(0);
  const [showBase, setShowBase] = useState(false);
  const [saving, setSaving] = useState(false);
  const writer = useAiWriter("conflict");
  const [suggesting, setSuggesting] = useState<number | null>(null);
  /** Conflicts whose output is the AI suggestion, until they are changed again. */
  const [suggested, setSuggested] = useState<boolean[]>(() => conflicts.map(() => false));
  const host = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const ids = useRef<string[]>([]);
  const programmatic = useRef(false);

  const done = (k: number) => hasPick(choices[k] as Choice) || !!edited[k];
  const settled = conflicts.filter((_, k) => done(k)).length;

  const decoration = (line: number, count: number, model: monaco.editor.ITextModel) => ({
    range:
      count > 0
        ? new monaco.Range(line, 1, line + count - 1, model.getLineMaxColumn(line + count - 1))
        : new monaco.Range(line, 1, line, 1),
    options: {
      isWholeLine: count > 0,
      className: count > 0 ? outClass : undefined,
      linesDecorationsClassName: count > 0 ? undefined : outEmptyClass,
      stickiness: monaco.editor.TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges,
    },
  });

  useEffect(() => {
    if (!host.current) return;
    const { text, spans } = buildOutput(regions, choices);
    const model = monaco.editor.createModel(text, languageFor(file));
    const editor = monaco.editor.create(host.current, {
      model,
      automaticLayout: true,
      fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
      fontSize: 12,
      lineHeight: 19,
      scrollBeyondLastLine: false,
      minimap: { enabled: false },
      lineDecorationsWidth: 8,
    });
    editorRef.current = editor;
    ids.current = model.deltaDecorations(
      [],
      spans.map((s) => decoration(s.line, s.count, model)),
    );
    // Typing inside a conflict's part of the result counts as resolving it.
    const sub = model.onDidChangeContent((e) => {
      if (programmatic.current) return;
      const touched = ids.current.map((id) => {
        const r = model.getDecorationRange(id);
        return !!r && e.changes.some((c) => monaco.Range.areIntersectingOrTouching(r, c.range));
      });
      if (touched.some(Boolean)) setEdited((prev) => prev.map((v, k) => v || !!touched[k]));
    });
    return () => {
      sub.dispose();
      editor.dispose();
      model.dispose();
      editorRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- created once per file
  }, []);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  /** Replaces conflict `k`'s part of the result with the lines `choice` picks. */
  const setChoice = (k: number, choice: Choice) => {
    const region = conflicts[k];
    setChoices((prev) => prev.map((c, j) => (j === k ? choice : c)));
    setSuggested((prev) => prev.map((v, j) => v && j !== k));
    setActive(k);
    if (region) replaceOutput(k, conflictOutput(region, choice));
  };

  /** Asks the local model for merged lines of conflict `k` and puts them in the result. */
  const suggest = async (k: number) => {
    setSuggesting(k);
    setActive(k);
    const answer = await writer.run(
      repoPath,
      { kind: "conflictHunk", path: file, index: k },
      () => {},
    );
    setSuggesting(null);
    if (!answer) return;
    replaceOutput(k, answer.text === "" ? [] : answer.text.split("\n"));
    setEdited((prev) => prev.map((v, j) => v || j === k));
    setSuggested((prev) => prev.map((v, j) => v || j === k));
    toast.success(t("mergeTool.suggestionApplied", { n: k + 1 }));
  };

  /** Writes `lines` as conflict `k`'s part of the result (undoable in the editor). */
  const replaceOutput = (k: number, lines: string[]) => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    const id = ids.current[k];
    if (!editor || !model || !id) return;
    const range = model.getDecorationRange(id);
    if (!range) return;
    const empty = range.isEmpty();
    const start = range.startLineNumber;
    const replace = empty
      ? new monaco.Range(start, 1, start, 1)
      : new monaco.Range(start, 1, range.endLineNumber + 1, 1);
    programmatic.current = true;
    editor.executeEdits("merge-tool", [{ range: replace, text: linesText(lines) }]);
    programmatic.current = false;
    const [nextId] = model.deltaDecorations([id], [decoration(start, lines.length, model)]);
    ids.current[k] = nextId ?? id;
  };

  const goTo = (k: number) => {
    if (k < 0 || k >= conflicts.length) return;
    setActive(k);
    grid.current
      ?.querySelector(`[data-conflict="${k}"]`)
      ?.scrollIntoView({ block: "center", behavior: "smooth" });
    const range =
      ids.current[k] && editorRef.current?.getModel()?.getDecorationRange(ids.current[k]);
    if (range) editorRef.current?.revealLineInCenter(range.startLineNumber);
  };

  const save = async () => {
    const text = editorRef.current?.getValue();
    if (text === undefined || saving) return;
    const left = conflicts.length - settled;
    if (left > 0) {
      const ok = await confirmDialog({
        title: t("mergeTool.unresolvedTitle", { count: left }),
        body: t("mergeTool.unresolvedBody", { count: left }),
        confirm: t("mergeTool.markResolved"),
      });
      if (!ok) return;
    }
    setSaving(true);
    const ok = await ops.resolveConflict(file, finalText(text, conflict.finalNewline));
    setSaving(false);
    if (ok) onDone();
  };

  // Ctrl/Cmd+S marks the file resolved.
  const saveRef = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    saveRef.current = () => void save();
  });
  useEffect(() => {
    const action = editorRef.current?.addAction({
      id: "arbor.resolve",
      label: t("mergeTool.markResolved"),
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => saveRef.current(),
    });
    return () => action?.dispose();
  }, [t]);

  const take = async (side: "ours" | "theirs") => {
    if (await ops.takeConflictSide([file], side)) onDone();
  };

  const columns: ("ours" | "base" | "theirs")[] = showBase
    ? ["ours", "base", "theirs"]
    : ["ours", "theirs"];
  const sideName = (c: "ours" | "base" | "theirs") =>
    c === "base" ? t("mergeTool.base") : labels[c];

  let k = -1;
  return (
    <>
      <style>{`.${outClass}{background:color-mix(in srgb,var(--accent) 12%,transparent)}.${outEmptyClass}{background:var(--warning);width:3px!important;margin-left:3px}`}</style>
      <Header path={file} onClose={onClose}>
        <span className="min-w-0 truncate text-[0.846rem] text-fg-2" data-testid="merge-conflicts">
          {t("mergeTool.conflictsDone", { done: settled, total: conflicts.length })}
        </span>
        <div className="flex shrink-0 items-center">
          <Tip label={t("mergeTool.previous")}>
            <button
              type="button"
              aria-label={t("mergeTool.previous")}
              disabled={active <= 0}
              onClick={() => goTo(active - 1)}
              className="rounded-ui p-1 text-fg-1 hover:bg-bg-3 disabled:opacity-40"
            >
              <ChevronUp size={15} />
            </button>
          </Tip>
          <span className="w-12 text-center text-[0.846rem] tabular-nums">
            {active + 1}/{conflicts.length}
          </span>
          <Tip label={t("mergeTool.next")}>
            <button
              type="button"
              aria-label={t("mergeTool.next")}
              disabled={active >= conflicts.length - 1}
              onClick={() => goTo(active + 1)}
              className="rounded-ui p-1 text-fg-1 hover:bg-bg-3 disabled:opacity-40"
            >
              <ChevronDown size={15} />
            </button>
          </Tip>
        </div>
        <label className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[0.923rem] text-fg-1">
          <input
            type="checkbox"
            checked={showBase}
            onChange={(e) => setShowBase(e.target.checked)}
            className="accent-[var(--accent)]"
          />
          {t("mergeTool.showBase")}
        </label>
        {tool && (
          <Tip label={t("mergeTool.openIn", { name: tool.name })}>
            <button
              type="button"
              aria-label={t("mergeTool.openIn", { name: tool.name })}
              onClick={() => void openConflictInTool(repoPath, tool, file)}
              className="shrink-0 rounded-ui p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
            >
              <ExternalLink size={15} />
            </button>
          </Tip>
        )}
      </Header>

      <div className="flex min-h-0 flex-[3] flex-col border-b border-line">
        <div
          className="grid shrink-0 border-b border-line bg-bg-2 text-[0.846rem]"
          style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }}
        >
          {columns.map((c) => (
            <div
              key={c}
              className="flex items-center gap-2 border-r border-line px-3 py-1.5 last:border-r-0"
            >
              <span className={`h-2 w-2 rounded-full ${dot[c]}`} />
              <span className="min-w-0 flex-1 truncate font-medium">{sideName(c)}</span>
              {c !== "base" && (
                <Button size="sm" variant="ghost" onClick={() => void take(c)}>
                  {t("mergeTool.takeAll")}
                </Button>
              )}
            </div>
          ))}
        </div>
        <div
          ref={grid}
          className="min-h-0 flex-1 overflow-auto font-mono text-[0.846rem] leading-[19px]"
          data-testid="merge-sides"
        >
          <div
            className="grid"
            style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }}
          >
            {regions.map((r, i) => {
              if (r.kind === "same")
                return <SameRows key={i} lines={r.lines} columns={columns.length} />;
              k++;
              const index = k;
              const choice = choices[index] as Choice;
              return (
                <ConflictRows
                  key={i}
                  index={index}
                  region={r}
                  choice={choice}
                  active={active === index}
                  done={done(index)}
                  columns={columns}
                  labels={labels}
                  onChange={(c) => setChoice(index, c)}
                  onFocus={() => setActive(index)}
                  suggested={!!suggested[index]}
                  ai={
                    writer.available ? (
                      <AiWriteButton
                        running={suggesting === index}
                        onRun={() => void suggest(index)}
                        onStop={writer.stop}
                        disabled={suggesting !== null}
                        label={t("mergeTool.suggest")}
                        hint={t("mergeTool.suggestHint", { model: writer.model })}
                        className="h-6 text-[0.846rem]"
                        testId={`ai-suggest-${index}`}
                      />
                    ) : null
                  }
                />
              );
            })}
          </div>
        </div>
      </div>

      <div className="flex min-h-0 flex-[2] flex-col">
        <div className="flex shrink-0 items-center gap-2 bg-bg-2 px-3 py-1.5 text-[0.846rem]">
          <span className="font-medium">{t("mergeTool.output")}</span>
          <span className="text-fg-2">{t("mergeTool.outputHint")}</span>
          <span className="flex-1" />
          <Button size="sm" variant="primary" disabled={saving} onClick={() => void save()}>
            <Check size={13} />
            {t("mergeTool.markResolved")}
          </Button>
        </div>
        <div ref={host} className="min-h-0 flex-1" data-testid="merge-output" />
      </div>
    </>
  );
}

const dot = { ours: "bg-accent", base: "bg-fg-3", theirs: "bg-[var(--lane-6,#d86bff)]" };
const tint = {
  ours: "bg-[color-mix(in_srgb,var(--accent)_10%,transparent)]",
  base: "bg-bg-2",
  theirs: "bg-[color-mix(in_srgb,#d86bff_10%,transparent)]",
};

/** Unchanged lines, shown in every column; long runs fold to their ends. */
function SameRows({ lines, columns }: { lines: string[]; columns: number }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const fold = !open && lines.length > 8;
  const shown = fold ? [...lines.slice(0, 3), null, ...lines.slice(-3)] : lines;
  return (
    <>
      {Array.from({ length: columns }, (_, c) => (
        <div key={c} className="border-r border-line py-0.5 text-fg-2 last:border-r-0">
          {shown.map((l, i) =>
            l === null ? (
              <button
                key={i}
                type="button"
                onClick={() => setOpen(true)}
                className="block w-full bg-bg-2 px-3 text-left font-sans text-fg-3 hover:text-fg-1"
              >
                {t("mergeTool.unchanged", { count: lines.length - 6 })}
              </button>
            ) : (
              <div key={i} className="truncate pl-9 pr-3 whitespace-pre">
                {l || " "}
              </div>
            ),
          )}
        </div>
      ))}
    </>
  );
}

function ConflictRows({
  index,
  region,
  choice,
  active,
  done,
  columns,
  labels,
  onChange,
  onFocus,
  suggested,
  ai,
}: {
  suggested: boolean;
  ai: React.ReactNode;
  labels: SideLabels;
  index: number;
  region: ConflictRegion;
  choice: Choice;
  active: boolean;
  done: boolean;
  columns: ("ours" | "base" | "theirs")[];
  onChange: (c: Choice) => void;
  onFocus: () => void;
}) {
  const { t } = useTranslation();
  const both = choice.ours.some(Boolean) && choice.theirs.some(Boolean);
  const all = (side: "ours" | "theirs", on: boolean): Choice => ({
    ...choice,
    [side]: choice[side].map(() => on),
  });
  const line = (side: "ours" | "theirs", i: number, on: boolean): Choice => ({
    ...choice,
    [side]: choice[side].map((v, j) => (j === i ? on : v)),
  });
  return (
    <>
      <div
        data-conflict={index}
        style={{ gridColumn: `span ${columns.length}` }}
        className={`flex items-center gap-2 border-y border-line px-3 py-1 font-sans ${
          active ? "bg-bg-3" : "bg-bg-2"
        }`}
        onClick={onFocus}
      >
        {done ? (
          <Check size={13} className="text-success" />
        ) : (
          <CircleAlert size={13} className="text-warning" />
        )}
        <span className="font-medium">{t("mergeTool.conflict", { n: index + 1 })}</span>
        {suggested && (
          <span className="flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--accent)_15%,transparent)] px-1.5 text-[0.769rem] text-accent">
            <Sparkles size={10} />
            {t("mergeTool.suggested")}
          </span>
        )}
        <span className="flex-1" />
        {ai}
        {both && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onChange({ ...choice, theirsFirst: !choice.theirsFirst })}
          >
            <ArrowDownUp size={13} />
            {choice.theirsFirst ? t("mergeTool.theirsFirst") : t("mergeTool.oursFirst")}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            onChange({
              ours: choice.ours.map(() => true),
              theirs: choice.theirs.map(() => true),
              theirsFirst: choice.theirsFirst,
            })
          }
        >
          {t("mergeTool.takeBoth")}
        </Button>
      </div>
      {columns.map((c) => {
        if (c === "base")
          return (
            <div key={c} className={`border-r border-line py-0.5 ${tint.base}`}>
              {region.base.length === 0 && (
                <div className="px-3 font-sans text-fg-3 italic">{t("mergeTool.noBase")}</div>
              )}
              {region.base.map((l, i) => (
                <div key={i} className="truncate pl-9 pr-3 whitespace-pre text-fg-2">
                  {l || " "}
                </div>
              ))}
            </div>
          );
        const lines = region[c];
        const picked = choice[c];
        const count = picked.filter(Boolean).length;
        return (
          <div key={c} className={`border-r border-line py-0.5 last:border-r-0 ${tint[c]}`}>
            <label className="flex cursor-pointer items-center gap-2 px-3 py-0.5 font-sans text-[0.846rem] text-fg-1">
              <input
                type="checkbox"
                aria-label={t("mergeTool.pickHunk", { n: index + 1, side: labels[c] })}
                checked={lines.length > 0 && count === lines.length}
                ref={(el) => {
                  if (el) el.indeterminate = count > 0 && count < lines.length;
                }}
                disabled={lines.length === 0}
                onChange={(e) => onChange(all(c, e.target.checked))}
                className="accent-[var(--accent)]"
              />
              {lines.length === 0
                ? t("mergeTool.noLines")
                : t("mergeTool.lines", { count: lines.length })}
            </label>
            {lines.map((l, i) => (
              <label
                key={i}
                className={`flex cursor-pointer items-center gap-2 pr-3 pl-3 hover:bg-bg-3/50 ${
                  picked[i] ? "text-fg-0" : "text-fg-2"
                }`}
              >
                <input
                  type="checkbox"
                  aria-label={t("mergeTool.pickLine", { n: i + 1, side: labels[c] })}
                  checked={!!picked[i]}
                  onChange={(e) => onChange(line(c, i, e.target.checked))}
                  className="shrink-0 accent-[var(--accent)]"
                />
                <span className="min-w-0 truncate whitespace-pre">{l || " "}</span>
              </label>
            ))}
          </div>
        );
      })}
    </>
  );
}
