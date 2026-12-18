import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { GitFork, Lock, RefreshCw, Search } from "lucide-react";
import { inputClass } from "../../components/Dialog";
import { getBackend, unwrap, type RemoteRepo } from "../../ipc";
import { fuzzyFilter } from "../../lib/fuzzy";
import { relativeTime, useNow } from "../../lib/time";
import { useErrorMessage } from "../welcome/useRepoActions";
import { ProviderBadge } from "./ProviderBadge";
import { PROVIDER_NAMES, useAccounts } from "./useAccounts";
import { plainInput } from "../../lib/plainInput";

type Protocol = "https" | "ssh";

/** Picks a repository of a connected account to clone; hidden without an account. */
export function RemoteRepoPicker({
  disabled,
  onPick,
}: {
  disabled?: boolean;
  onPick: (url: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const errorMessage = useErrorMessage();
  const now = useNow();
  const { accounts: all } = useAccounts();
  // Jira accounts track issues and host no repositories.
  const accounts = all.filter((a) => a.kind !== "jira");
  const [accountId, setAccountId] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [protocol, setProtocol] = useState<Protocol>("https");
  const [picked, setPicked] = useState<string | null>(null);
  const account = accounts.find((a) => a.id === accountId) ?? accounts[0];

  const repos = useQuery({
    queryKey: ["hosting-repos", account?.id],
    queryFn: async () => unwrap(await (await getBackend()).commands.hostingRepos(account?.id ?? 0)),
    enabled: !!account,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const shown = useMemo(
    () =>
      fuzzyFilter(repos.data ?? [], query, (r) => [r.fullName, r.description ?? ""]).map(
        (m) => m.item,
      ),
    [repos.data, query],
  );

  if (!account) return null;

  const urlOf = (r: RemoteRepo, p: Protocol) => (p === "ssh" && r.cloneSsh) || r.cloneHttps;
  const pick = (r: RemoteRepo, p = protocol) => {
    setPicked(r.fullName);
    onPick(urlOf(r, p));
  };

  return (
    <section className="mb-4" aria-label={t("clone.fromAccount")}>
      <div className="mb-1.5 flex items-center gap-2">
        <span className="text-[0.923rem] font-medium text-fg-1">{t("clone.fromAccount")}</span>
        {accounts.length > 1 ? (
          <select
            value={account.id}
            onChange={(e) => {
              setAccountId(Number(e.target.value));
              setPicked(null);
            }}
            className={`${inputClass} h-7 w-auto py-0`}
            aria-label={t("clone.account")}
            disabled={disabled}
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.login} · {PROVIDER_NAMES[a.kind]}
              </option>
            ))}
          </select>
        ) : (
          <span className="flex items-center gap-1.5 text-fg-2">
            <ProviderBadge kind={account.kind} size={12} />
            {account.login}
          </span>
        )}
        <div className="ml-auto flex rounded-ui bg-bg-1 p-0.5" role="radiogroup">
          {(["https", "ssh"] as const).map((p) => (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={protocol === p}
              disabled={disabled}
              onClick={() => {
                setProtocol(p);
                const r = repos.data?.find((x) => x.fullName === picked);
                if (r) pick(r, p);
              }}
              className={`rounded-[4px] px-2 py-0.5 text-[0.846rem] ${
                protocol === p ? "bg-bg-4 text-fg-0" : "text-fg-2 hover:text-fg-0"
              }`}
            >
              {p.toUpperCase()}
            </button>
          ))}
        </div>
      </div>
      <div className="rounded-ui bg-bg-1 ring-1 ring-line">
        <label className="flex items-center gap-2 border-b border-line px-2.5">
          <Search size={13} className="shrink-0 text-fg-3" />
          <input
            {...plainInput}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("clone.searchRepos")}
            aria-label={t("clone.searchRepos")}
            className="h-8 min-w-0 flex-1 bg-transparent outline-none placeholder:text-fg-3"
            spellCheck={false}
            disabled={disabled}
          />
          <button
            type="button"
            onClick={() => void repos.refetch()}
            aria-label={t("clone.reloadRepos")}
            title={t("clone.reloadRepos")}
            className="rounded-ui p-1 text-fg-3 hover:bg-bg-3 hover:text-fg-0"
            disabled={disabled || repos.isFetching}
          >
            <RefreshCw size={12} className={repos.isFetching ? "animate-spin" : ""} />
          </button>
        </label>
        <ul className="h-44 overflow-y-auto p-1" role="listbox" aria-label={t("clone.repos")}>
          {repos.isPending ? (
            Array.from({ length: 5 }, (_, i) => (
              <li key={i} className="mx-1 my-1.5 h-6 animate-pulse rounded-ui bg-bg-3" />
            ))
          ) : repos.isError ? (
            <li className="p-2 text-fg-2">{errorMessage(repos.error)}</li>
          ) : shown.length === 0 ? (
            <li className="p-2 text-fg-2">{t("clone.noRepos")}</li>
          ) : (
            shown.map((r) => (
              <li
                key={r.fullName}
                role="option"
                aria-selected={picked === r.fullName}
                tabIndex={disabled ? -1 : 0}
                onClick={() => !disabled && pick(r)}
                onKeyDown={(e) => {
                  if (!disabled && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    pick(r);
                  }
                }}
                title={r.description ?? undefined}
                className={`flex cursor-default items-center gap-2 rounded-ui px-2 py-1 outline-none ${
                  picked === r.fullName
                    ? "bg-accent/20 text-fg-0"
                    : "hover:bg-bg-3 focus-visible:bg-bg-3"
                }`}
              >
                <span className="min-w-0 flex-1 truncate">
                  <span className="text-fg-0">{r.fullName}</span>
                  {r.description && (
                    <span className="ml-2 text-[0.846rem] text-fg-3">{r.description}</span>
                  )}
                </span>
                {r.fork && (
                  <GitFork size={12} className="shrink-0 text-fg-3" aria-label={t("clone.fork")} />
                )}
                {r.private && (
                  <Lock size={12} className="shrink-0 text-fg-3" aria-label={t("clone.private")} />
                )}
                {r.updatedAt && (
                  <span className="shrink-0 text-right text-[0.846rem] whitespace-nowrap text-fg-3">
                    {relativeTime(t, Date.parse(r.updatedAt), now, i18n.language)}
                  </span>
                )}
              </li>
            ))
          )}
        </ul>
      </div>
    </section>
  );
}
