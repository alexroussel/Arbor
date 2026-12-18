import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import * as RadixDialog from "@radix-ui/react-dialog";
import {
  Bot,
  Code,
  GitBranch,
  Keyboard,
  Languages,
  Palette,
  Plug,
  Search,
  Settings2,
  SquareTerminal,
  UserRound,
  Wrench,
  X,
} from "lucide-react";
import {
  AUTO_FETCH_STEPS,
  THEMES,
  ZOOM_STEPS,
  useUi,
  type AutoFetchMinutes,
  type DiffMode,
  type LanguagePref,
  type PrefsSection,
} from "../../app/store";
import { useGitInfo } from "../../app/App";
import { getCommands } from "../../lib/commands";
import { ShortcutEditor, capturingKeys } from "./ShortcutEditor";
import { formatKeys } from "../../lib/keys";
import type { PullMode } from "../../ipc";
import { LANGUAGE_NAMES } from "../../i18n";
import { pickTool, useExternalTools } from "../tools/useExternalTools";
import { useTerminalShells } from "../terminal/useTerminalShells";
import { useSigning } from "../signing/useSigning";
import { ProfilesEditor } from "../profiles/ProfilesEditor";
import { checkForUpdates } from "../updates/useUpdates";
import { IntegrationsEditor } from "../integrations/IntegrationsEditor";
import { useSshKeyDialog } from "../signing/SshKeyDialog";
import { Button } from "@arbor/ui";
import { AiSettings } from "../ai/AiSettings";
import type { SignatureFormat } from "../../ipc";
import { plainInput } from "../../lib/plainInput";

const SECTIONS: { id: PrefsSection; icon: typeof Settings2; later?: true }[] = [
  { id: "general", icon: Settings2 },
  { id: "appearance", icon: Palette },
  { id: "editor", icon: Code },
  { id: "git", icon: GitBranch },
  { id: "language", icon: Languages },
  { id: "shortcuts", icon: Keyboard },
  { id: "advanced", icon: Wrench },
  { id: "profiles", icon: UserRound },
  { id: "terminal", icon: SquareTerminal },
  { id: "externalTools", icon: Wrench },
  { id: "integrations", icon: Plug },
  { id: "ai", icon: Bot },
];

interface Row {
  id: string;
  section: PrefsSection;
  label: string;
  hint?: string;
  control: ReactNode;
}

const selectClass =
  "h-7 min-w-40 rounded-ui bg-bg-1 px-2 text-fg-0 ring-1 ring-line outline-none focus:ring-accent";

function Select<T extends string | number>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <select
      aria-label={label}
      className={selectClass}
      value={String(value)}
      onChange={(e) => {
        const found = options.find((o) => String(o.value) === e.target.value);
        if (found) onChange(found.value);
      }}
    >
      {options.map((o) => (
        <option key={String(o.value)} value={String(o.value)}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-[18px] w-8 shrink-0 rounded-full transition-colors duration-150 ${
        checked ? "bg-accent" : "bg-bg-4"
      }`}
    >
      <span
        className={`absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white shadow transition-[left] duration-150 ${
          checked ? "left-[16px]" : "left-[2px]"
        }`}
      />
    </button>
  );
}

function useRows(): Row[] {
  const { t } = useTranslation();
  const ui = useUi();
  const git = useGitInfo();
  const tools = useExternalTools();
  const shells = useTerminalShells();
  const signing = useSigning();
  const showSshKey = useSshKeyDialog((s) => s.show);
  const format = signing.config?.format ?? "openpgp";
  const keyOptions = signing.keys.filter((k) => k.format === format);
  const currentKey = signing.config?.key ?? "";
  if (currentKey && !keyOptions.some((k) => k.id === currentKey))
    keyOptions.unshift({ format, id: currentKey, label: currentKey });

  const pullModes: PullMode[] = ["fastForward", "fastForwardOnly", "rebase", "fetchAll"];
  const diffModes: DiffMode[] = ["hunk", "inline", "split"];
  const languages: LanguagePref[] = ["system", "en", "fr"];

  return [
    {
      id: "autoFetch",
      section: "general",
      label: t("prefs.autoFetch"),
      hint: t("prefs.autoFetchHint"),
      control: (
        <Select<AutoFetchMinutes>
          label={t("prefs.autoFetch")}
          value={ui.autoFetchMinutes}
          onChange={ui.setAutoFetchMinutes}
          options={AUTO_FETCH_STEPS.map((m) => ({
            value: m,
            label: m === 0 ? t("prefs.off") : t("prefs.everyMinutes", { count: m }),
          }))}
        />
      ),
    },
    {
      id: "pullMode",
      section: "general",
      label: t("prefs.pullMode"),
      hint: t("pull.defaultHint"),
      control: (
        <Select<PullMode>
          label={t("prefs.pullMode")}
          value={ui.pullMode}
          onChange={ui.setPullMode}
          options={pullModes.map((m) => ({ value: m, label: t(`pull.modes.${m}`) }))}
        />
      ),
    },
    {
      id: "autoStash",
      section: "general",
      label: t("prefs.autoStash"),
      hint: t("prefs.autoStashHint"),
      control: (
        <Switch label={t("prefs.autoStash")} checked={ui.autoStash} onChange={ui.setAutoStash} />
      ),
    },
    {
      id: "learningMode",
      section: "general",
      label: t("prefs.learningMode"),
      hint: t("prefs.learningModeHint"),
      control: (
        <Switch
          label={t("prefs.learningMode")}
          checked={ui.learningMode}
          onChange={ui.setLearningMode}
        />
      ),
    },
    {
      id: "checkUpdates",
      section: "general",
      label: t("updates.atStartup"),
      hint: t("updates.atStartupHint"),
      control: (
        <div className="flex items-center gap-2">
          <Button size="sm" onClick={() => void checkForUpdates()}>
            {t("updates.check")}
          </Button>
          <Switch
            label={t("updates.atStartup")}
            checked={ui.checkUpdates}
            onChange={ui.setCheckUpdates}
          />
        </div>
      ),
    },
    {
      id: "theme",
      section: "appearance",
      label: t("status.theme"),
      control: (
        <Select
          label={t("status.theme")}
          value={ui.theme}
          onChange={ui.setTheme}
          options={THEMES.map((th) => ({ value: th, label: t(`status.themes.${th}`) }))}
        />
      ),
    },
    {
      id: "zoom",
      section: "appearance",
      label: t("status.zoom"),
      hint: `${formatKeys("$mod+Equal")} / ${formatKeys("$mod+Minus")} / ${formatKeys("$mod+Digit0")}`,
      control: (
        <Select<number>
          label={t("status.zoom")}
          value={ui.zoom}
          onChange={ui.setZoom}
          options={ZOOM_STEPS.map((z) => ({ value: z, label: `${Math.round(z * 100)} %` }))}
        />
      ),
    },
    {
      id: "density",
      section: "appearance",
      label: t("prefs.compactGraph"),
      control: (
        <Switch
          label={t("prefs.compactGraph")}
          checked={ui.graphDensity === "compact"}
          onChange={(v) => ui.setGraphDensity(v ? "compact" : "comfortable")}
        />
      ),
    },
    {
      id: "dimMerges",
      section: "appearance",
      label: t("prefs.dimMerges"),
      control: (
        <Switch label={t("prefs.dimMerges")} checked={ui.dimMerges} onChange={ui.setDimMerges} />
      ),
    },
    {
      id: "diffMode",
      section: "editor",
      label: t("prefs.diffMode"),
      control: (
        <Select<DiffMode>
          label={t("prefs.diffMode")}
          value={ui.diffMode}
          onChange={(diffMode) => ui.setDiffPref({ diffMode })}
          options={diffModes.map((m) => ({ value: m, label: t(`diff.modes.${m}`) }))}
        />
      ),
    },
    ...(
      [
        ["diffWrap", "prefs.wrap"],
        ["diffMinimap", "prefs.minimap"],
        ["diffIgnoreWhitespace", "prefs.ignoreWhitespace"],
      ] as const
    ).map(([key, labelKey]) => ({
      id: key,
      section: "editor" as const,
      label: t(labelKey),
      control: (
        <Switch
          label={t(labelKey)}
          checked={ui[key]}
          onChange={(v: boolean) => ui.setDiffPref({ [key]: v })}
        />
      ),
    })),
    {
      id: "gitVersion",
      section: "git",
      label: t("prefs.gitVersion"),
      hint: git.data?.program,
      control: <span className="font-mono text-fg-1">{git.data?.version ?? "—"}</span>,
    },
    {
      id: "forceLease",
      section: "git",
      label: t("prefs.forceLease"),
      hint: t("prefs.forceLeaseHint"),
      control: <span className="text-fg-2">{t("prefs.always")}</span>,
    },
    {
      id: "signingFormat",
      section: "git",
      label: t("signing.format"),
      control: (
        <Select<SignatureFormat>
          label={t("signing.format")}
          value={format}
          onChange={(f) => void signing.update({ format: f, key: null })}
          options={(["openpgp", "ssh", "x509"] as const).map((f) => ({
            value: f,
            label: t(`signing.formats.${f}`),
          }))}
        />
      ),
    },
    {
      id: "signingKey",
      section: "git",
      label: t("signing.keyLabel"),
      hint: keyOptions.length === 0 ? t("signing.noKeys") : undefined,
      control: (
        <Select<string>
          label={t("signing.keyLabel")}
          value={currentKey}
          onChange={(key) => void signing.update({ key: key || null })}
          options={[
            { value: "", label: t("signing.defaultKey") },
            ...keyOptions.map((k) => ({ value: k.id, label: k.label })),
          ]}
        />
      ),
    },
    {
      id: "signCommits",
      section: "git",
      label: t("signing.signCommits"),
      hint: t("signing.signCommitsHint"),
      control: (
        <Switch
          label={t("signing.signCommits")}
          checked={signing.config?.signCommits ?? false}
          onChange={(v) => void signing.update({ signCommits: v })}
        />
      ),
    },
    {
      id: "sshKey",
      section: "git",
      label: t("sshKey.title"),
      hint: t("sshKey.hint"),
      control: (
        <Button
          variant="secondary"
          onClick={() =>
            showSshKey((path) => {
              if (format === "ssh" && !currentKey) void signing.update({ key: path });
            })
          }
        >
          {t("sshKey.generate")}
        </Button>
      ),
    },
    {
      id: "language",
      section: "language",
      label: t("prefs.language"),
      control: (
        <Select<LanguagePref>
          label={t("prefs.language")}
          value={ui.language}
          onChange={ui.setLanguage}
          options={languages.map((l) => ({
            value: l,
            label: l === "system" ? t("prefs.languages.system") : LANGUAGE_NAMES[l],
          }))}
        />
      ),
    },
    ...(["editor", "terminal", "diff"] as const).map((kind) => {
      const label = t(
        kind === "editor"
          ? "prefs.defaultEditor"
          : kind === "terminal"
            ? "prefs.defaultTerminal"
            : "prefs.defaultDiffTool",
      );
      const found = (tools.data ?? []).filter((x) => x.kind === kind);
      const current = pickTool(
        tools.data,
        kind,
        kind === "editor"
          ? ui.externalEditor
          : kind === "terminal"
            ? ui.externalTerminal
            : ui.externalDiffTool,
      );
      return {
        id: `tool-${kind}`,
        section: "externalTools" as const,
        label,
        hint: current?.program,
        control: found.length ? (
          <Select<string>
            label={label}
            value={current?.id ?? ""}
            onChange={(id) => ui.setExternalTool(kind, id)}
            options={found.map((x) => ({ value: x.id, label: x.name }))}
          />
        ) : (
          <span className="text-fg-2">{tools.isPending ? "…" : t("prefs.noneDetected")}</span>
        ),
      };
    }),
    {
      id: "terminalShell",
      section: "terminal",
      label: t("terminal.shell"),
      hint: t("terminal.shellHint"),
      control: (
        <Select<string>
          label={t("terminal.shell")}
          value={ui.terminalShell}
          onChange={ui.setTerminalShell}
          options={[
            { value: "", label: t("terminal.shellDefault") },
            ...(shells.data ?? []).map((s) => ({ value: s, label: s })),
            // Keep a saved choice visible even if it is no longer detected.
            ...(ui.terminalShell && !(shells.data ?? []).includes(ui.terminalShell)
              ? [{ value: ui.terminalShell, label: ui.terminalShell }]
              : []),
          ]}
        />
      ),
    },
    {
      id: "restorePoints",
      section: "advanced",
      label: t("prefs.restorePoints"),
      hint: t("prefs.restorePointsHint"),
      control: <span className="text-fg-2">{t("prefs.days", { count: 7 })}</span>,
    },
  ];
}

/** Number of visible commands whose title matches `query`. */
function useShortcutMatches(query: string) {
  const { t } = useTranslation();
  return getCommands().filter(
    (c) => !c.hidden && (!query || t(c.titleKey).toLowerCase().includes(query)),
  ).length;
}

function RowView({ row }: { row: Row }) {
  return (
    <div className="flex min-h-12 items-center gap-4 border-b border-[var(--border)] py-2">
      <div className="min-w-0 flex-1">
        <div className="text-fg-0">{row.label}</div>
        {row.hint && <div className="text-[0.885rem] text-pretty text-fg-2">{row.hint}</div>}
      </div>
      {row.control}
    </div>
  );
}

export function PreferencesDialog() {
  const { t } = useTranslation();
  const section = useUi((s) => s.prefs);
  const { openPrefs, closePrefs } = useUi.getState();
  const [query, setQuery] = useState("");
  const rows = useRows();
  const q = query.trim().toLowerCase();

  const matches = useMemo(
    () =>
      q
        ? rows.filter((r) =>
            [r.label, r.hint ?? "", t(`prefs.sections.${r.section}`)]
              .join(" ")
              .toLowerCase()
              .includes(q),
          )
        : [],
    [rows, q, t],
  );

  const shortcutMatches = useShortcutMatches(q);
  const current = SECTIONS.find((s) => s.id === section);

  return (
    <RadixDialog.Root open={section !== null} onOpenChange={(o) => !o && closePrefs()}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-[var(--overlay)] backdrop-blur-[2px]" />
        <RadixDialog.Content
          aria-describedby={undefined}
          // Escape cancels a shortcut being recorded rather than closing the screen.
          onEscapeKeyDown={(e) => capturingKeys && e.preventDefault()}
          className="fixed top-1/2 left-1/2 z-50 flex h-[min(640px,calc(100%-48px))] w-[min(900px,calc(100%-32px))] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[10px] bg-bg-2 shadow-ui outline-none"
        >
          <nav className="flex w-56 shrink-0 flex-col gap-0.5 bg-bg-1 p-2.5">
            <RadixDialog.Title className="px-2 pt-1.5 pb-2.5 text-[1.154rem] font-semibold">
              {t("tabs.preferences")}
            </RadixDialog.Title>
            <label className="relative mb-2 block">
              <Search
                size={13}
                className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-fg-3"
              />
              <input
                {...plainInput}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("prefs.search")}
                aria-label={t("prefs.search")}
                className="h-7 w-full rounded-ui bg-bg-2 pr-2 pl-7 text-fg-0 ring-1 ring-line outline-none placeholder:text-fg-3 focus:ring-accent"
              />
            </label>
            <div className="min-h-0 flex-1 overflow-auto">
              {SECTIONS.map(({ id, icon: Icon, later }) => (
                <button
                  key={id}
                  onClick={() => {
                    setQuery("");
                    openPrefs(id);
                  }}
                  aria-current={!q && section === id ? "page" : undefined}
                  className={`flex h-8 w-full items-center gap-2.5 rounded-ui px-2 text-left ${
                    !q && section === id
                      ? "bg-accent-soft text-fg-0"
                      : "text-fg-1 hover:bg-bg-3 hover:text-fg-0"
                  } ${later ? "opacity-60" : ""}`}
                >
                  <Icon size={14} className="shrink-0" />
                  <span className="truncate">{t(`prefs.sections.${id}`)}</span>
                </button>
              ))}
            </div>
          </nav>

          <section className="flex min-w-0 flex-1 flex-col">
            <header className="flex h-12 shrink-0 items-center gap-2 px-6">
              <h2 className="flex-1 truncate text-[1.077rem] font-semibold">
                {q
                  ? t("prefs.results", { query: query.trim() })
                  : current && t(`prefs.sections.${current.id}`)}
              </h2>
              <RadixDialog.Close
                className="rounded-ui p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
                aria-label={t("common.close")}
              >
                <X size={16} />
              </RadixDialog.Close>
            </header>
            <div className="min-h-0 flex-1 overflow-auto px-6 pb-6">
              {q ? (
                <>
                  {matches.map((r) => (
                    <RowView key={r.id} row={r} />
                  ))}
                  <ShortcutEditor query={q} />
                  {matches.length === 0 && shortcutMatches === 0 && (
                    <p className="pt-4 text-fg-2">{t("prefs.noResults")}</p>
                  )}
                </>
              ) : current?.id === "shortcuts" ? (
                <ShortcutEditor query="" />
              ) : current?.id === "profiles" ? (
                <ProfilesEditor />
              ) : current?.id === "integrations" ? (
                <IntegrationsEditor />
              ) : current?.id === "ai" ? (
                <AiSettings />
              ) : current?.later ? (
                <p className="pt-2 text-fg-2">{t("prefs.later")}</p>
              ) : (
                rows.filter((r) => r.section === section).map((r) => <RowView key={r.id} row={r} />)
              )}
            </div>
          </section>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
