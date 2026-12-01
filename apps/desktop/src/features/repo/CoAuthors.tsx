import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { UserRound, X } from "lucide-react";
import { getBackend, unwrap } from "../../ipc";
import { fuzzyFilter } from "../../lib/fuzzy";

/** `Name <email>`, the form of a `Co-authored-by:` trailer. */
const TRAILER = /^[^<>]+<[^\s@<>]+@[^\s<>]+>$/;
const MAX_SUGGESTIONS = 6;

export const authorsKey = (path: string) => ["authors", path] as const;

/**
 * Co-authors of the next commit: chips plus a field suggesting the repository's authors
 * (most active first). Any `Name <email>` typed by hand is accepted too.
 */
export function CoAuthors({
  path,
  value,
  onChange,
}: {
  path: string;
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const authors = useQuery({
    queryKey: authorsKey(path),
    queryFn: async () => unwrap(await (await getBackend()).commands.listAuthors(path)),
    staleTime: 5 * 60_000,
    enabled: open,
  });

  const suggestions = useMemo(() => {
    const free = (authors.data ?? []).filter((a) => !value.includes(`${a.name} <${a.email}>`));
    return fuzzyFilter(free, query, (a) => [a.name, a.email])
      .slice(0, MAX_SUGGESTIONS)
      .map((m) => m.item);
  }, [authors.data, query, value]);

  const add = (trailer: string) => {
    if (!value.includes(trailer)) onChange([...value, trailer]);
    setQuery("");
    setActive(0);
    // Closed until the next keystroke: the list opens upwards over the message fields.
    setOpen(false);
  };
  const typed = query.trim();
  const canAddTyped = TRAILER.test(typed);

  return (
    <div className="relative mt-1.5">
      <div className="flex min-h-8 flex-wrap items-center gap-1 rounded-ui bg-bg-2 px-1.5 py-1 focus-within:ring-1 focus-within:ring-focus">
        <UserRound size={13} className="ml-0.5 shrink-0 text-fg-3" aria-hidden />
        {value.map((c) => (
          <span
            key={c}
            className="flex max-w-full items-center gap-1 rounded-[4px] bg-bg-4 py-0.5 pr-0.5 pl-1.5 text-[0.846rem]"
            title={c}
          >
            <span className="truncate">{c.replace(/\s*<.*$/, "")}</span>
            <button
              type="button"
              onClick={() => onChange(value.filter((x) => x !== c))}
              className="rounded-[3px] p-0.5 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
              aria-label={t("commit.removeCoAuthor", { name: c })}
            >
              <X size={11} />
            </button>
          </span>
        ))}
        <input
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(query !== "")}
          onBlur={() => setOpen(false)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" && !open) {
              e.preventDefault();
              setOpen(true);
            } else if (e.key === "ArrowDown" && suggestions.length) {
              e.preventDefault();
              setActive((i) => (i + 1) % suggestions.length);
            } else if (e.key === "ArrowUp" && suggestions.length) {
              e.preventDefault();
              setActive((i) => (i - 1 + suggestions.length) % suggestions.length);
            } else if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
              // Plain Enter picks; Ctrl/Cmd+Enter still commits.
              e.preventDefault();
              const pick = suggestions[active];
              if (open && pick) add(`${pick.name} <${pick.email}>`);
              else if (canAddTyped) add(typed);
            } else if (e.key === "Backspace" && !query && value.length) {
              onChange(value.slice(0, -1));
            } else if (e.key === "Escape" && open) {
              e.stopPropagation();
              setOpen(false);
            }
          }}
          placeholder={value.length ? "" : t("commit.coAuthorsPlaceholder")}
          aria-label={t("commit.coAuthors")}
          role="combobox"
          aria-expanded={open && suggestions.length > 0}
          aria-controls="co-author-suggestions"
          className="h-6 min-w-24 flex-1 bg-transparent text-fg-0 outline-none placeholder:text-fg-3"
        />
      </div>
      {open && (suggestions.length > 0 || canAddTyped) && (
        <ul
          id="co-author-suggestions"
          role="listbox"
          // The commit form sits at the bottom of the panel: suggestions open upwards.
          className="absolute inset-x-0 bottom-full z-30 mb-1 rounded-ui bg-bg-2 p-1 shadow-ui ring-1 ring-[var(--border-strong)]"
        >
          {suggestions.map((a, i) => (
            <li
              key={a.email}
              role="option"
              aria-selected={i === active}
              // mousedown, not click: the field must not lose focus first.
              onMouseDown={(e) => {
                e.preventDefault();
                add(`${a.name} <${a.email}>`);
              }}
              onMouseEnter={() => setActive(i)}
              className={`flex cursor-default items-center gap-2 rounded-[4px] px-2 py-1 ${
                i === active ? "bg-accent text-accent-fg" : ""
              }`}
            >
              <span className="truncate font-medium">{a.name}</span>
              <span
                className={`truncate text-[0.846rem] ${i === active ? "opacity-80" : "text-fg-2"}`}
              >
                {a.email}
              </span>
              <span
                className={`ml-auto shrink-0 text-[0.769rem] tabular-nums ${
                  i === active ? "opacity-80" : "text-fg-3"
                }`}
              >
                {t("commit.authorCommits", { count: a.commits })}
              </span>
            </li>
          ))}
          {suggestions.length === 0 && canAddTyped && (
            <li
              role="option"
              aria-selected
              onMouseDown={(e) => {
                e.preventDefault();
                add(typed);
              }}
              className="cursor-default rounded-[4px] bg-accent px-2 py-1 text-accent-fg"
            >
              {t("commit.addCoAuthor", { name: typed })}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
