import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { FolderX, LayoutList, Pin, PinOff, Search, X } from "lucide-react";
import { Kbd, Skeleton, laneColor } from "@arbor/ui";
import { getBackend, unwrap, type RecentRepo } from "../../ipc";
import { fuzzyFilter } from "../../lib/fuzzy";
import { registerCommand } from "../../lib/commands";
import { relativeTime, useNow } from "../../lib/time";
import { hashIndex } from "../../app/TabBar";
import { useUi } from "../../app/store";
import { Tip } from "../../components/Tip";
import { RECENT_KEY, useOpenRepository } from "./useRepoActions";
import { useShortcut } from "../../app/useShortcut";
import { plainInput } from "../../lib/plainInput";

function Highlight({ text, indices }: { text: string; indices: number[] }) {
  if (!indices.length) return <>{text}</>;
  const set = new Set(indices);
  return (
    <>
      {[...text].map((ch, i) =>
        set.has(i) ? (
          <mark key={i} className="rounded-[2px] bg-accent-soft text-accent">
            {ch}
          </mark>
        ) : (
          <span key={i}>{ch}</span>
        ),
      )}
    </>
  );
}

function EmptyIllustration() {
  return (
    <svg width="120" height="72" viewBox="0 0 120 72" aria-hidden className="opacity-80">
      <g fill="none" strokeWidth="3" strokeLinecap="round">
        <path d="M30 66V8" stroke="var(--fg-3)" strokeDasharray="2 7" />
        <path d="M30 48c0-10 30-8 30-20V14" stroke={laneColor(2)} />
        <path d="M30 40c0-8 60-6 60-18v-6" stroke={laneColor(1)} opacity="0.6" />
      </g>
      <circle
        cx="30"
        cy="56"
        r="7"
        fill="var(--bg-2)"
        stroke="var(--fg-3)"
        strokeWidth="2.5"
        strokeDasharray="3 3"
      />
      <circle cx="60" cy="14" r="6" fill={laneColor(2)} />
      <circle cx="90" cy="16" r="5" fill={laneColor(1)} opacity="0.6" />
    </svg>
  );
}

export function RecentRepos() {
  const { t, i18n } = useTranslation();
  const searchKeys = useShortcut("welcome.focusSearch");
  const manageKeys = useShortcut("repos.manage");
  const qc = useQueryClient();
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const open = useOpenRepository();
  const theme = useUi((s) => s.theme) === "light" ? "light" : "dark";
  const now = useNow();

  const recent = useQuery({
    queryKey: RECENT_KEY,
    queryFn: async () => unwrap(await (await getBackend()).commands.listRecentRepos()),
  });

  const remove = useMutation({
    mutationFn: async (path: string) =>
      unwrap(await (await getBackend()).commands.removeRecentRepo(path)),
    onSuccess: () => qc.invalidateQueries({ queryKey: RECENT_KEY }),
  });
  const pin = useMutation({
    mutationFn: async (r: RecentRepo) =>
      unwrap(await (await getBackend()).commands.setRecentRepoPinned(r.path, !r.pinned)),
    onSuccess: () => qc.invalidateQueries({ queryKey: RECENT_KEY }),
  });

  useEffect(
    () =>
      registerCommand({
        id: "welcome.focusSearch",
        titleKey: "commands.focusSearch",
        keys: ["$mod+Alt+KeyF"],
        allowInInput: true,
        run: () => {
          inputRef.current?.focus();
          inputRef.current?.select();
        },
      }),
    [],
  );

  const results = useMemo(
    // Repositories found by a folder scan but never opened only show in the manager.
    () =>
      fuzzyFilter(
        (recent.data ?? []).filter((r) => r.lastOpened > 0),
        query,
        (r) => [r.name, r.path],
      ),
    [recent.data, query],
  );

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && results[0]?.item.exists) open.mutate(results[0].item.path);
    if (e.key === "Escape") setQuery("");
  };

  return (
    <section aria-labelledby="recent-title">
      <div className="mb-3 flex items-center gap-3">
        <h2
          id="recent-title"
          className="text-[0.846rem] font-semibold tracking-[0.06em] text-fg-2 uppercase"
        >
          {t("welcome.recent")}
        </h2>
        {recent.data && (
          <span className="rounded-full bg-bg-3 px-1.5 font-mono text-[0.769rem] text-fg-2">
            {recent.data.filter((r) => r.lastOpened > 0).length}
          </span>
        )}
        <Tip label={manageKeys ? `${t("repos.manage")} (${manageKeys})` : t("repos.manage")}>
          <button
            onClick={() => useUi.getState().setRepoManagerOpen(true)}
            className="flex items-center gap-1 rounded-[4px] px-1.5 py-0.5 text-[0.885rem] text-fg-2 hover:bg-bg-3 hover:text-fg-0"
          >
            <LayoutList size={13} /> {t("repos.manage")}
          </button>
        </Tip>
        <div className="relative ml-auto w-[min(340px,50%)]">
          <Search size={14} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-fg-3" />
          <input
            {...plainInput}
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={t("welcome.search")}
            aria-label={t("welcome.search")}
            className="h-8 w-full rounded-ui bg-bg-2 pr-28 pl-8 text-fg-0 ring-1 ring-transparent transition-shadow outline-none placeholder:text-fg-3 focus:ring-accent"
          />
          <span className="absolute top-1/2 right-1.5 -translate-y-1/2">
            {query ? (
              <button
                onClick={() => setQuery("")}
                className="rounded-[4px] p-1 text-fg-2 hover:text-fg-0"
                aria-label="Clear"
              >
                <X size={13} />
              </button>
            ) : (
              searchKeys && <Kbd>{searchKeys}</Kbd>
            )}
          </span>
        </div>
      </div>

      <div className="overflow-hidden rounded-[10px] bg-bg-2">
        {recent.isPending ? (
          <div className="flex flex-col gap-2 p-3">
            {Array.from({ length: 5 }, (_, i) => (
              <div key={i} className="flex items-center gap-3 px-1 py-1">
                <Skeleton className="h-8 w-8" />
                <div className="flex-1">
                  <Skeleton className="mb-1.5 h-3 w-40" />
                  <Skeleton className="h-2.5 w-72" />
                </div>
                <Skeleton className="h-2.5 w-20" />
              </div>
            ))}
          </div>
        ) : recent.data?.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
            <EmptyIllustration />
            <p className="mt-2 font-semibold">{t("welcome.emptyTitle")}</p>
            <p className="text-fg-2">{t("welcome.emptyBody")}</p>
          </div>
        ) : results.length === 0 ? (
          <p className="px-6 py-8 text-center text-fg-2">{t("welcome.noResults", { query })}</p>
        ) : (
          <ul role="list" className="py-1">
            <AnimatePresence initial={false}>
              {results.map(({ item: r, match, field }) => {
                const color = laneColor(hashIndex(r.name), theme);
                return (
                  <motion.li
                    key={r.path}
                    layout="position"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.15 }}
                  >
                    <div
                      role="button"
                      tabIndex={0}
                      aria-disabled={!r.exists}
                      onClick={() => r.exists && open.mutate(r.path)}
                      onKeyDown={(e) => e.key === "Enter" && r.exists && open.mutate(r.path)}
                      className={`group mx-1 flex items-center gap-3 rounded-ui px-3 py-2 ${
                        r.exists ? "cursor-default hover:bg-bg-3" : "opacity-55"
                      }`}
                    >
                      <span
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[7px] font-semibold uppercase"
                        style={{ background: `${color}26`, color }}
                      >
                        {r.exists ? r.name.slice(0, 1) : <FolderX size={15} />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="truncate font-medium text-fg-0">
                            <Highlight text={r.name} indices={field === 0 ? match.indices : []} />
                          </span>
                          {r.pinned && <Pin size={12} className="shrink-0 text-accent" />}
                          {!r.exists && (
                            <span className="rounded-[4px] bg-bg-4 px-1.5 text-[0.769rem] text-warning">
                              {t("welcome.missing")}
                            </span>
                          )}
                        </span>
                        <span className="block truncate font-mono text-[0.846rem] text-fg-2">
                          <Highlight text={r.path} indices={field === 1 ? match.indices : []} />
                        </span>
                      </span>
                      <span className="shrink-0 text-[0.885rem] text-fg-3 group-hover:hidden">
                        {relativeTime(t, r.lastOpened, now, i18n.language)}
                      </span>
                      <span className="hidden shrink-0 items-center gap-0.5 group-hover:flex group-focus-within:flex">
                        <Tip label={r.pinned ? t("welcome.unpin") : t("welcome.pin")}>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              pin.mutate(r);
                            }}
                            className="rounded-[4px] p-1.5 text-fg-2 hover:bg-bg-4 hover:text-fg-0"
                            aria-label={r.pinned ? t("welcome.unpin") : t("welcome.pin")}
                          >
                            {r.pinned ? <PinOff size={14} /> : <Pin size={14} />}
                          </button>
                        </Tip>
                        <Tip label={t("welcome.remove")}>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              remove.mutate(r.path);
                            }}
                            className="rounded-[4px] p-1.5 text-fg-2 hover:bg-bg-4 hover:text-danger"
                            aria-label={t("welcome.remove")}
                          >
                            <X size={14} />
                          </button>
                        </Tip>
                      </span>
                    </div>
                  </motion.li>
                );
              })}
            </AnimatePresence>
          </ul>
        )}
      </div>
    </section>
  );
}
