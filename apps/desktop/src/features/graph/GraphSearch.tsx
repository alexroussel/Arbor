import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, ListFilter, Search, X } from "lucide-react";
import { getBackend, unwrap, type GraphMeta } from "../../ipc";
import { registerCommand } from "../../lib/commands";
import { useErrorMessage } from "../welcome/useRepoActions";
import { plainInput } from "../../lib/plainInput";

/** Search state of one repository's graph (`Ctrl/Cmd+F`). */
export function useGraphSearch(path: string, meta: GraphMeta | undefined) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [filter, setFilter] = useState(false);
  const [current, setCurrent] = useState(0);
  const [focusToken, setFocusToken] = useState(0);

  useEffect(() => {
    const id = setTimeout(() => setDebounced(query.trim()), 200);
    return () => clearTimeout(id);
  }, [query]);

  const result = useQuery({
    queryKey: ["search", path, meta, debounced],
    queryFn: async () => unwrap(await (await getBackend()).commands.searchGraph(path, debounced)),
    enabled: open && debounced.length > 0 && meta !== undefined,
    staleTime: Infinity,
    placeholderData: (prev) => prev,
  });

  useEffect(() => {
    const off = registerCommand({
      id: "graph.search",
      titleKey: "commands.searchCommits",
      keys: ["$mod+KeyF"],
      allowInInput: true,
      // Inside the diff editor, Ctrl/Cmd+F is Monaco's own find widget.
      enabled: () => !document.activeElement?.closest(".monaco-editor"),
      run: () => {
        setOpen(true);
        setFocusToken((n) => n + 1);
      },
    });
    return off;
  }, []);

  const matches = useMemo(
    () => (debounced && result.data ? result.data : []),
    [debounced, result.data],
  );
  const matchSet = useMemo(() => new Set(matches), [matches]);

  return {
    open,
    query,
    filter,
    matches,
    matchSet,
    current: Math.min(current, Math.max(0, matches.length - 1)),
    pending: result.isFetching || query.trim() !== debounced,
    error: result.error,
    focusToken,
    setQuery: (q: string) => {
      setQuery(q);
      setCurrent(0);
    },
    setCurrent,
    toggleFilter: () => setFilter((f) => !f),
    /** Opens the search with `q`, e.g. `author:"Ada"`, in filter mode by default. */
    showQuery: (q: string, asFilter = true) => {
      setOpen(true);
      setQuery(q);
      setCurrent(0);
      setFilter(asFilter);
    },
    close: () => {
      setOpen(false);
      setQuery("");
      setDebounced("");
      setFilter(false);
    },
  };
}

export type GraphSearchState = ReturnType<typeof useGraphSearch>;

export function GraphSearch({
  search,
  onGoTo,
}: {
  search: GraphSearchState;
  onGoTo: (row: number) => void;
}) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const input = useRef<HTMLInputElement>(null);
  const { matches, current } = search;

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [search.focusToken]);

  // Jump to the first match when results arrive.
  const first = matches[0];
  useEffect(() => {
    if (first !== undefined) onGoTo(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the first match changes
  }, [first]);

  const go = (delta: number) => {
    if (matches.length === 0) return;
    const next = (current + delta + matches.length) % matches.length;
    search.setCurrent(next);
    const row = matches[next];
    if (row !== undefined) onGoTo(row);
  };

  const status = search.error
    ? errorMessage(search.error)
    : search.query.trim() && !search.pending
      ? matches.length
        ? t("search.count", { current: current + 1, total: matches.length })
        : t("search.none")
      : "";

  return (
    <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-bg-2 px-3">
      <Search size={14} className="text-fg-2" />
      <input
        {...plainInput}
        ref={input}
        value={search.query}
        onChange={(e) => search.setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            go(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            search.close();
          }
        }}
        placeholder={t("search.placeholder")}
        aria-label={t("commands.searchCommits")}
        className="min-w-0 flex-1 bg-transparent text-fg-0 outline-none placeholder:text-fg-3"
      />
      <span
        className={`shrink-0 tabular-nums ${search.error ? "text-danger" : "text-fg-2"}`}
        aria-live="polite"
      >
        {status}
      </span>
      {[
        { label: t("search.prev"), icon: <ChevronUp size={15} />, onClick: () => go(-1) },
        { label: t("search.next"), icon: <ChevronDown size={15} />, onClick: () => go(1) },
      ].map((b) => (
        <button
          key={b.label}
          aria-label={b.label}
          title={b.label}
          disabled={matches.length === 0}
          onClick={b.onClick}
          className="flex h-7 w-7 items-center justify-center rounded-ui text-fg-2 hover:bg-bg-3 hover:text-fg-0 disabled:opacity-40"
        >
          {b.icon}
        </button>
      ))}
      <button
        aria-label={t("search.filter")}
        title={t("search.filter")}
        aria-pressed={search.filter}
        onClick={search.toggleFilter}
        className={`flex h-7 w-7 items-center justify-center rounded-ui ${
          search.filter ? "bg-bg-4 text-fg-0" : "text-fg-2 hover:bg-bg-3 hover:text-fg-0"
        }`}
      >
        <ListFilter size={15} />
      </button>
      <button
        aria-label={t("search.close")}
        title={t("search.close")}
        onClick={search.close}
        className="flex h-7 w-7 items-center justify-center rounded-ui text-fg-2 hover:bg-bg-3 hover:text-fg-0"
      >
        <X size={15} />
      </button>
    </div>
  );
}
