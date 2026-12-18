import { useMemo, useState } from "react";
import * as RadixDialog from "@radix-ui/react-dialog";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { Search } from "lucide-react";
import { Kbd } from "@arbor/ui";
import { getCommands, getPaletteItems, type PaletteItem } from "../lib/commands";
import { fuzzyMatch } from "../lib/fuzzy";
import { formatKeys } from "../lib/keys";
import { loadUsage, recordUse, usageScore } from "../lib/frequency";
import { plainInput } from "../lib/plainInput";

export const usePalette = create<{ open: boolean; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

const GROUP_ORDER = [
  "actions",
  "branches",
  "files",
  "tabs",
  "workspaces",
  "repositories",
  "preferences",
];
const MAX_RESULTS = 60;

interface Ranked {
  item: PaletteItem;
  indices: number[];
  score: number;
}

/** Ranks items: fuzzy score on the title (then subtitle), boosted by recent use. */
export function rankPalette(items: PaletteItem[], query: string, usage = loadUsage()): Ranked[] {
  const ranked: Ranked[] = [];
  for (const item of items) {
    const freq = usageScore(item.id, usage);
    if (!query.trim()) {
      ranked.push({ item, indices: [], score: freq });
      continue;
    }
    const onTitle = fuzzyMatch(query, item.title);
    // Subtitles (paths, remotes) only match as a contiguous substring: fuzzy matching across
    // long text finds nearly everything.
    const onSubtitle =
      !onTitle && item.subtitle?.toLowerCase().includes(query.trim().toLowerCase())
        ? fuzzyMatch(query, item.subtitle)
        : null;
    const match = onTitle ?? onSubtitle;
    if (!match) continue;
    ranked.push({
      item,
      indices: onTitle ? match.indices : [],
      score: match.score - (onTitle ? 0 : 300) + freq * 40,
    });
  }
  // Without a query, keep sections together (frequent entries first inside each one).
  const byGroup = (a: Ranked, b: Ranked) =>
    GROUP_ORDER.indexOf(a.item.group) - GROUP_ORDER.indexOf(b.item.group);
  ranked.sort(
    (a, b) =>
      (query.trim() ? 0 : byGroup(a, b)) ||
      b.score - a.score ||
      GROUP_ORDER.indexOf(a.item.group) - GROUP_ORDER.indexOf(b.item.group) ||
      a.item.title.localeCompare(b.item.title),
  );
  return ranked.slice(0, MAX_RESULTS);
}

function Highlight({ text, indices }: { text: string; indices: number[] }) {
  if (indices.length === 0) return <>{text}</>;
  const set = new Set(indices);
  return (
    <>
      {[...text].map((ch, i) =>
        set.has(i) ? (
          <mark
            key={i}
            className="bg-transparent font-semibold text-accent [[aria-selected=true]_&]:text-current [[aria-selected=true]_&]:underline"
          >
            {ch}
          </mark>
        ) : (
          ch
        ),
      )}
    </>
  );
}

export function CommandPalette() {
  const open = usePalette((s) => s.open);
  const setOpen = usePalette((s) => s.setOpen);
  return (
    <RadixDialog.Root open={open} onOpenChange={setOpen}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-[var(--overlay)]" />
        <RadixDialog.Content
          aria-describedby={undefined}
          className="fixed top-[12%] left-1/2 z-50 flex max-h-[70%] w-[min(640px,calc(100%-32px))] -translate-x-1/2 flex-col overflow-hidden rounded-[10px] bg-bg-2 shadow-ui ring-1 ring-[var(--border-strong)] outline-none"
        >
          {open && <PaletteBody onClose={() => setOpen(false)} />}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

function PaletteBody({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  // Snapshot of every entry when the palette opens.
  const items = useMemo<PaletteItem[]>(() => {
    const commands = getCommands()
      .filter((c) => !c.hidden && (!c.enabled || c.enabled()))
      .map((c) => ({
        id: `cmd:${c.id}`,
        title: t(c.titleKey),
        group: "actions",
        keys: c.keys,
        run: c.run,
      }));
    return [...commands, ...getPaletteItems()];
  }, [t]);

  const results = useMemo(() => rankPalette(items, query), [items, query]);
  const current = Math.min(active, Math.max(0, results.length - 1));

  const choose = (r: Ranked | undefined) => {
    if (!r) return;
    recordUse(r.item.id);
    onClose();
    // Let the dialog close (and restore focus) before running the action.
    setTimeout(() => r.item.run(), 0);
  };

  return (
    <>
      <RadixDialog.Title className="sr-only">{t("palette.title")}</RadixDialog.Title>
      <label className="flex h-12 shrink-0 items-center gap-2.5 border-b border-border px-4">
        <Search size={16} className="text-fg-2" />
        <input
          {...plainInput}
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => Math.min(results.length - 1, a + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(0, a - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              choose(results[current]);
            }
          }}
          placeholder={t("palette.placeholder")}
          className="min-w-0 flex-1 bg-transparent text-[1.077rem] text-fg-0 outline-none placeholder:text-fg-3"
          role="combobox"
          aria-expanded
          aria-controls="palette-results"
          aria-activedescendant={results[current] ? `palette-${current}` : undefined}
        />
      </label>
      <ul id="palette-results" role="listbox" className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {results.length === 0 && (
          <li className="px-3 py-6 text-center text-fg-2">{t("palette.empty")}</li>
        )}
        {results.map((r, i) => {
          const showGroup = i === 0 || results[i - 1]?.item.group !== r.item.group;
          return (
            <li key={r.item.id} role="presentation">
              {showGroup && !query && (
                <div className="px-2.5 pt-2 pb-1 text-[0.77rem] font-semibold tracking-wide text-fg-3 uppercase">
                  {t(`palette.groups.${r.item.group}`)}
                </div>
              )}
              <div
                id={`palette-${i}`}
                role="option"
                aria-selected={i === current}
                className={`flex h-8 cursor-default items-center gap-3 rounded-ui px-2.5 ${
                  i === current ? "bg-accent text-accent-fg" : "text-fg-0"
                }`}
                onMouseMove={() => setActive(i)}
                onClick={() => choose(r)}
              >
                <span className="min-w-0 truncate">
                  <Highlight text={r.item.title} indices={r.indices} />
                </span>
                {r.item.subtitle && (
                  <span
                    className={`min-w-0 flex-1 truncate ${i === current ? "opacity-80" : "text-fg-2"}`}
                  >
                    {r.item.subtitle}
                  </span>
                )}
                <span className="flex-1" />
                {query && (
                  <span className={`text-[0.846rem] ${i === current ? "opacity-80" : "text-fg-3"}`}>
                    {t(`palette.groups.${r.item.group}`)}
                  </span>
                )}
                {r.item.keys?.[0] && <Kbd>{formatKeys(r.item.keys[0])}</Kbd>}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
