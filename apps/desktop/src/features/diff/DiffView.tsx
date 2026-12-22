import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronDown,
  ChevronUp,
  FileClock,
  FileCode,
  Image as ImageIcon,
  Map as MapIcon,
  Save,
  ScanText,
  Trash2,
  WrapText,
  GitCompare,
  X,
} from "lucide-react";
import { Button, Skeleton } from "@arbor/ui";
import { getBackend, unwrap, type DiffTarget, type FileStatus, type LineRef } from "../../ipc";
import { useUi, type DiffMode } from "../../app/store";
import { Tip } from "../../components/Tip";
import { toast } from "../../components/Toaster";
import { formatKeys } from "../../lib/keys";
import { formatBytes, isImagePath } from "../../lib/files";
import { ImageDiff } from "./ImageDiff";
import { openDiffInTool, useDefaultTool } from "../tools/useExternalTools";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import { useRepoMutation } from "../repo/useRepoData";
import { StatusBadge } from "../repo/FileList";
import {
  analyzeHunks,
  linesInNewRange,
  linesInOldRange,
  MAX_INLINE_DELETIONS,
  type HunkInfo,
} from "./hunks";
import { applyTheme, languageFor, monaco } from "./monaco";
import { openBlame, openHistory } from "../history/store";

export interface DiffFile {
  path: string;
  oldPath: string | null;
  status: FileStatus;
  target: DiffTarget;
}

const MODES: DiffMode[] = ["hunk", "inline", "split"];

function Toggle({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tip label={label}>
      <button
        aria-label={label}
        aria-pressed={active}
        className={`flex h-7 w-7 items-center justify-center rounded-ui ${
          active ? "bg-bg-4 text-fg-0" : "text-fg-2 hover:bg-bg-3 hover:text-fg-0"
        }`}
        onClick={onClick}
      >
        {children}
      </button>
    </Tip>
  );
}

export default function DiffView({
  repoPath,
  file,
  onClose,
}: {
  repoPath: string;
  file: DiffFile;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const qc = useQueryClient();
  const theme = useUi((s) => s.theme);
  const preferredMode = useUi((s) => s.diffMode);
  const wrap = useUi((s) => s.diffWrap);
  const minimap = useUi((s) => s.diffMinimap);
  const diffTool = useDefaultTool("diff");
  const ignoreWhitespace = useUi((s) => s.diffIgnoreWhitespace);
  const setDiffPref = useUi((s) => s.setDiffPref);

  const key = ["diff", repoPath, file.target, file.path, file.oldPath] as const;
  const diff = useQuery({
    queryKey: key,
    queryFn: async () =>
      unwrap(
        await (
          await getBackend()
        ).commands.fileDiff(repoPath, file.target, file.path, file.oldPath),
      ),
  });

  // The text view of an image is remembered for that file only.
  const [textFor, setTextFor] = useState<string | null>(null);
  const asText = textFor === file.path;
  // Images open in the image viewer; text images (SVG) can switch to the text diff.
  const image = isImagePath(file.path) && !!diff.data;
  const showImage = image && (!!diff.data?.binary || !asText);
  const textual = !!diff.data && !diff.data.binary && !showImage;

  const kind = file.target.kind;
  const editable = kind === "unstaged" && file.status !== "deleted";
  const hunks = useMemo(() => analyzeHunks(diff.data?.hunks ?? []), [diff.data]);
  const deletions = useMemo(
    () => hunks.reduce((n, h) => n + h.changes.filter((c) => c.ref.old).length, 0),
    [hunks],
  );
  const additions = hunks.reduce((n, h) => n + h.changes.length, 0) - deletions;
  const splitOnly = deletions > MAX_INLINE_DELETIONS;
  const mode = splitOnly ? "split" : preferredMode;

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ["diff", repoPath] });
  };
  const applyLines = useRepoMutation(
    repoPath,
    "applyLines",
    (v: { lines: LineRef[]; op: "stage" | "unstage" | "discard" }) => [
      repoPath,
      file.path,
      v.lines,
      v.op,
    ],
  );
  const stageFile = useRepoMutation(repoPath, "stagePaths", () => [repoPath, [file.path]]);
  const unstageFile = useRepoMutation(repoPath, "unstagePaths", () => [repoPath, [file.path]]);
  const discardFile = useRepoMutation(repoPath, "discardPaths", () => [repoPath, [file.path]]);
  const save = useRepoMutation(repoPath, "saveWorktreeFile", (content: string) => [
    repoPath,
    file.path,
    content,
  ]);

  const run = (op: "stage" | "unstage" | "discard", lines: LineRef[]) => {
    if (lines.length === 0) return;
    applyLines.mutate(
      { lines, op },
      {
        onSuccess: () => {
          if (op === "discard") toast.success(t("staging.discarded"));
          void refresh();
        },
        onError: (e) => toast.error(errorMessage(e), fixFor(e)),
      },
    );
  };
  const runRef = useRef(run);

  // --- Monaco ------------------------------------------------------------------------------
  const host = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const zonesRef = useRef<string[]>([]);
  const [selection, setSelection] = useState<LineRef[]>([]);
  const [dirty, setDirty] = useState(false);

  const hunksRef = useRef<HunkInfo[]>(hunks);
  const kindRef = useRef(kind);

  /** Action bar above each hunk: header text and stage / unstage / discard buttons. */
  const renderZones = () => {
    const editor = editorRef.current;
    if (!editor) return;
    const mod = editor.getModifiedEditor();
    mod.changeViewZones((acc) => {
      zonesRef.current.forEach((id) => acc.removeZone(id));
      zonesRef.current = hunksRef.current.map((h) => {
        // Monaco sets inline styles (display: block…) on the zone node: lay out an inner bar.
        const zone = document.createElement("div");
        zone.className = "arbor-hunk-zone";
        const dom = document.createElement("div");
        dom.className = "arbor-hunk-bar";
        zone.appendChild(dom);
        const label = document.createElement("span");
        label.className = "arbor-hunk-label";
        label.textContent = `@@ -${h.hunk.oldStart},${h.hunk.oldLines} +${h.hunk.newStart},${h.hunk.newLines} @@ ${h.hunk.header}`;
        dom.appendChild(label);
        const all = h.changes.map((c) => c.ref);
        const button = (text: string, op: "stage" | "unstage" | "discard") => {
          const b = document.createElement("button");
          b.textContent = text;
          b.className = op === "discard" ? "arbor-hunk-btn danger" : "arbor-hunk-btn";
          b.onmousedown = (e) => e.preventDefault();
          b.onclick = () => runRef.current(op, all);
          dom.appendChild(b);
        };
        if (kindRef.current === "unstaged") {
          button(t("diff.discardHunk"), "discard");
          button(t("diff.stageHunk"), "stage");
        } else if (kindRef.current === "staged") {
          button(t("diff.unstageHunk"), "unstage");
        }
        return acc.addZone({
          // Right above the first changed line: always outside collapsed regions.
          afterLineNumber: Math.max(0, h.firstNew - 1),
          heightInPx: 26,
          domNode: zone,
        });
      });
    });
  };

  useEffect(() => {
    if (!host.current) return;
    const editor = monaco.editor.createDiffEditor(host.current, {
      automaticLayout: true,
      fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
      fontSize: 12,
      lineHeight: 19,
      scrollBeyondLastLine: false,
      renderOverviewRuler: true,
      originalEditable: false,
      contextmenu: true,
      diffWordWrap: "inherit",
      useInlineViewWhenSpaceIsLimited: false,
    });
    editorRef.current = editor;
    const updateSelection = () => {
      const info = hunksRef.current;
      const mod = editor.getModifiedEditor();
      const orig = editor.getOriginalEditor();
      const picked: LineRef[] = [];
      const pick = (sel: monaco.Selection | null, side: "new" | "old") => {
        if (!sel || sel.isEmpty()) return;
        const end =
          sel.endColumn === 1 && sel.endLineNumber > sel.startLineNumber
            ? sel.endLineNumber - 1
            : sel.endLineNumber;
        const lines =
          side === "new"
            ? linesInNewRange(info, sel.startLineNumber, end)
            : linesInOldRange(info, sel.startLineNumber, end);
        for (const line of lines) picked.push(line);
      };
      if (mod.hasTextFocus() || !orig.hasTextFocus()) pick(mod.getSelection(), "new");
      else pick(orig.getSelection(), "old");
      setSelection(picked);
    };
    const subs = [
      editor.getModifiedEditor().onDidChangeCursorSelection(updateSelection),
      editor.getOriginalEditor().onDidChangeCursorSelection(updateSelection),
      editor.onDidUpdateDiff(() => {
        renderZones();
        // After staging, the selected lines may no longer be changes: count them again.
        updateSelection();
      }),
    ];
    return () => {
      subs.forEach((s) => s.dispose());
      const model = editor.getModel();
      editor.dispose();
      model?.original.dispose();
      model?.modified.dispose();
      editorRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- created once per mount
  }, []);

  // Options, before the models: a large diff must never be laid out inline first.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.updateOptions({
      renderSideBySide: mode === "split",
      hideUnchangedRegions: { enabled: mode === "hunk", contextLineCount: 3, minimumLineCount: 4 },
      ignoreTrimWhitespace: ignoreWhitespace,
      wordWrap: wrap ? "on" : "off",
      minimap: { enabled: minimap },
      readOnly: !editable,
      glyphMargin: false,
      // Past this time the changed block is shown whole, without word-level changes.
      maxComputationTime: splitOnly ? 1000 : 5000,
    });
  }, [mode, splitOnly, wrap, minimap, ignoreWhitespace, editable]);

  // Models.
  useEffect(() => {
    const editor = editorRef.current;
    const d = diff.data;
    if (!editor || !d || d.binary) return;
    const language = languageFor(file.path);
    const original = monaco.editor.createModel(d.oldText, language);
    const modified = monaco.editor.createModel(d.newText, language);
    editor.setModel({ original, modified });
    setDirty(false);
    const sub = modified.onDidChangeContent(() => setDirty(modified.getValue() !== d.newText));
    renderZones();
    return () => {
      sub.dispose();
      // Emptied before the options of the next file apply: they may bring back the inline view.
      if (editorRef.current) editor.setModel(null);
      original.dispose();
      modified.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diff.data, file.path]);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  // Ctrl/Cmd+S saves the edited working-tree file.
  const saveNow = () => {
    const value = editorRef.current?.getModifiedEditor().getValue();
    if (!editable || value === undefined || !dirty) return;
    save.mutate(value, {
      onSuccess: () => {
        toast.success(t("diff.saved"));
        void refresh();
      },
      onError: (e) => toast.error(errorMessage(e), fixFor(e)),
    });
  };
  const saveRef = useRef(saveNow);
  // Monaco callbacks (view zones, actions) read the latest closures through refs.
  useLayoutEffect(() => {
    runRef.current = run;
    saveRef.current = saveNow;
    hunksRef.current = hunks;
    kindRef.current = kind;
  });
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const id = editor.getModifiedEditor().addAction({
      id: "arbor.save",
      label: t("diff.save"),
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => saveRef.current(),
    });
    return () => id.dispose();
  }, [t]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !(e.target as HTMLElement | null)?.closest(".monaco-editor"))
        onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const fail = (e: unknown) => toast.error(errorMessage(e), fixFor(e));
  const afterFileOp = () => {
    void refresh();
    onClose();
  };
  const slash = file.path.lastIndexOf("/");

  return (
    <div className="flex h-full min-w-0 flex-col bg-bg-1" data-testid="diff-view">
      {/* Both bars wrap when the diff is narrow (high zoom, small window) so that every
          control, close included, stays reachable. */}
      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-1">
        <StatusBadge status={file.status} />
        <span className="min-w-24 max-w-full truncate" title={file.path}>
          <span className="font-medium">{file.path.slice(slash + 1)}</span>
          {slash >= 0 && <span className="ml-1.5 text-fg-3">{file.path.slice(0, slash)}</span>}
        </span>
        {textual && (
          <span className="shrink-0 font-mono text-[0.846rem]">
            <span className="text-[var(--file-added)]">+{additions}</span>{" "}
            <span className="text-[var(--file-deleted)]">−{deletions}</span>
          </span>
        )}
        <span className="flex-1" />
        {image && !diff.data?.binary && (
          <Toggle
            label={t(showImage ? "diff.image.viewText" : "diff.image.viewImage")}
            active={false}
            onClick={() => setTextFor(showImage ? file.path : null)}
          >
            {showImage ? <FileCode size={15} /> : <ImageIcon size={15} />}
          </Toggle>
        )}
        {textual && (
          <>
            <div
              role="radiogroup"
              aria-label={t("diff.mode")}
              className="flex rounded-ui bg-bg-2 p-0.5"
            >
              {MODES.map((m) => (
                <button
                  key={m}
                  role="radio"
                  aria-checked={mode === m}
                  disabled={splitOnly && m !== "split"}
                  className={`h-6 rounded-[4px] px-2 text-[0.885rem] disabled:opacity-40 ${
                    mode === m ? "bg-bg-4 text-fg-0" : "text-fg-2 hover:text-fg-0"
                  }`}
                  onClick={() => setDiffPref({ diffMode: m })}
                >
                  {t(`diff.modes.${m}`)}
                </button>
              ))}
            </div>
            <Toggle
              label={t("diff.prev")}
              active={false}
              onClick={() => editorRef.current?.goToDiff("previous")}
            >
              <ChevronUp size={15} />
            </Toggle>
            <Toggle
              label={t("diff.next")}
              active={false}
              onClick={() => editorRef.current?.goToDiff("next")}
            >
              <ChevronDown size={15} />
            </Toggle>
            <Toggle
              label={t("diff.ignoreWhitespace")}
              active={ignoreWhitespace}
              onClick={() => setDiffPref({ diffIgnoreWhitespace: !ignoreWhitespace })}
            >
              <span className="font-mono text-[0.846rem]">␣</span>
            </Toggle>
            <Toggle
              label={t("diff.wrap")}
              active={wrap}
              onClick={() => setDiffPref({ diffWrap: !wrap })}
            >
              <WrapText size={15} />
            </Toggle>
            <Toggle
              label={t("diff.minimap")}
              active={minimap}
              onClick={() => setDiffPref({ diffMinimap: !minimap })}
            >
              <MapIcon size={15} />
            </Toggle>
          </>
        )}
        {file.status !== "untracked" &&
          !(file.status === "added" && (kind === "unstaged" || kind === "staged")) && (
            <Toggle
              label={t("history.open")}
              active={false}
              onClick={() => {
                openHistory(repoPath, file.path);
                onClose();
              }}
            >
              <FileClock size={15} />
            </Toggle>
          )}
        {file.status !== "deleted" && (kind === "unstaged" || kind === "staged") && (
          <Toggle
            label={t("history.openBlame")}
            active={false}
            onClick={() => {
              openBlame(repoPath, file.path);
              onClose();
            }}
          >
            <ScanText size={15} />
          </Toggle>
        )}
        {diffTool && file.status !== "conflicted" && (
          <Toggle
            label={t("tools.openDiffIn", { name: diffTool.name })}
            active={false}
            onClick={() => void openDiffInTool(repoPath, diffTool, file)}
          >
            <GitCompare size={15} />
          </Toggle>
        )}
        <Toggle label={t("diff.close")} active={false} onClick={onClose}>
          <X size={15} />
        </Toggle>
      </div>
      {(kind === "unstaged" || kind === "staged") && (
        <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-3 py-1">
          {kind === "unstaged" ? (
            <>
              <Button
                size="sm"
                variant="secondary"
                disabled={selection.length === 0}
                onClick={() => run("stage", selection)}
              >
                <ArrowDownToLine size={13} /> {t("diff.stageLines", { count: selection.length })}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={selection.length === 0}
                onClick={() => run("discard", selection)}
              >
                <Trash2 size={13} /> {t("diff.discardLines", { count: selection.length })}
              </Button>
              <span className="flex-1" />
              {editable && (
                <Tip label={formatKeys("$mod+KeyS")}>
                  <Button
                    size="sm"
                    variant={dirty ? "primary" : "ghost"}
                    disabled={!dirty}
                    onClick={saveNow}
                  >
                    <Save size={13} /> {t("diff.save")}
                  </Button>
                </Tip>
              )}
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  discardFile.mutate(undefined, { onSuccess: afterFileOp, onError: fail })
                }
              >
                <Trash2 size={13} /> {t("diff.discardFile")}
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() =>
                  stageFile.mutate(undefined, { onSuccess: afterFileOp, onError: fail })
                }
              >
                <ArrowDownToLine size={13} /> {t("diff.stageFile")}
              </Button>
            </>
          ) : (
            <>
              <Button
                size="sm"
                variant="secondary"
                disabled={selection.length === 0}
                onClick={() => run("unstage", selection)}
              >
                <ArrowUpFromLine size={13} /> {t("diff.unstageLines", { count: selection.length })}
              </Button>
              <span className="flex-1" />
              <Button
                size="sm"
                variant="primary"
                onClick={() =>
                  unstageFile.mutate(undefined, { onSuccess: afterFileOp, onError: fail })
                }
              >
                <ArrowUpFromLine size={13} /> {t("diff.unstageFile")}
              </Button>
            </>
          )}
        </div>
      )}
      {textual && splitOnly && (
        <p className="shrink-0 border-b border-border px-3 py-1.5 text-[0.923rem] text-fg-2">
          {t("diff.splitOnly", { count: deletions })}
        </p>
      )}
      <div className="relative min-h-0 flex-1">
        <div
          ref={host}
          className="absolute inset-0"
          style={{ visibility: textual ? "visible" : "hidden" }}
        />
        {diff.isPending && (
          <div className="absolute inset-0 space-y-2 bg-bg-1 p-4" data-testid="diff-loading">
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="h-4" />
            ))}
          </div>
        )}
        {diff.isError && (
          <div className="absolute inset-0 flex items-center justify-center bg-bg-1 text-danger">
            {errorMessage(diff.error)}
          </div>
        )}
        {showImage && diff.data && (
          <div className="absolute inset-0">
            <ImageDiff
              repoPath={repoPath}
              target={file.target}
              path={file.path}
              oldPath={file.oldPath}
              oldSize={diff.data.oldSize}
              newSize={diff.data.newSize}
            />
          </div>
        )}
        {diff.data?.binary && !showImage && (
          <div className="absolute inset-0 flex items-center justify-center bg-bg-1">
            <dl className="grid grid-cols-[auto_auto] gap-x-6 gap-y-1.5 rounded-ui bg-bg-2 p-5">
              <dt className="col-span-2 mb-1 font-semibold">{t("diff.binary")}</dt>
              <dt className="text-fg-2">{t("diff.before")}</dt>
              <dd className="font-mono">
                {diff.data.oldSize ? formatBytes(diff.data.oldSize) : "—"}
              </dd>
              <dt className="text-fg-2">{t("diff.after")}</dt>
              <dd className="font-mono">
                {diff.data.newSize ? formatBytes(diff.data.newSize) : "—"}
              </dd>
            </dl>
          </div>
        )}
        {textual && diff.data.hunks.length === 0 && (
          <div className="pointer-events-none absolute inset-x-0 top-10 text-center text-fg-2">
            {t("diff.noChanges")}
          </div>
        )}
      </div>
    </div>
  );
}
