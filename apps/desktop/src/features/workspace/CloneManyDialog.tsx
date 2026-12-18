import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CircleAlert,
  CircleCheck,
  Download,
  FolderOpen,
  LoaderCircle,
  Lock,
  Search,
} from "lucide-react";
import { Button } from "@arbor/ui";
import { Dialog, inputClass } from "../../components/Dialog";
import { toast } from "../../components/Toaster";
import { getBackend, unwrap, type RecentRepo, type RemoteRepo } from "../../ipc";
import { fuzzyFilter } from "../../lib/fuzzy";
import { PROVIDER_NAMES, useAccounts } from "../integrations/useAccounts";
import { joinPath, RECENT_KEY, repoNameFromUrl, useErrorMessage } from "../welcome/useRepoActions";
import { runPool } from "./useWorkspace";
import { plainInput } from "../../lib/plainInput";

type CloneState = "queued" | "running" | "done" | { failed: string };

let counter = 0;

/**
 * Clones several repositories of a connected account into one parent folder and adds them
 * to the workspace. Repositories already in the workspace are not offered.
 */
export function CloneManyDialog({
  folder,
  existing,
  onClose,
  onCloned,
}: {
  folder: string;
  existing: RecentRepo[];
  onClose: () => void;
  onCloned: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const { accounts: all } = useAccounts();
  const accounts = all.filter((a) => a.kind !== "jira");
  const [accountId, setAccountId] = useState<number | null>(null);
  const account = accounts.find((a) => a.id === accountId) ?? accounts[0];
  const [query, setQuery] = useState("");
  const [ssh, setSsh] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [parent, setParent] = useState<string | null>(null);
  const [states, setStates] = useState<Record<string, CloneState> | null>(null);
  const running =
    states !== null && Object.values(states).some((s) => s === "running" || s === "queued");

  const repos = useQuery({
    queryKey: ["hosting-repos", account?.id],
    queryFn: async () => unwrap(await (await getBackend()).commands.hostingRepos(account?.id ?? 0)),
    enabled: !!account,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const have = useMemo(() => new Set(existing.map((r) => r.name.toLowerCase())), [existing]);
  const offered = useMemo(
    () =>
      fuzzyFilter(
        (repos.data ?? []).filter((r) => !have.has(repoNameFromUrl(r.cloneHttps).toLowerCase())),
        query,
        (r) => [r.fullName, r.description ?? ""],
      ).map((m) => m.item),
    [repos.data, query, have],
  );

  const toggle = (r: RemoteRepo) =>
    setPicked((p) => {
      const next = new Set(p);
      if (next.has(r.fullName)) next.delete(r.fullName);
      else next.add(r.fullName);
      return next;
    });

  const chooseParent = async () => {
    const dir = await (await getBackend()).commands.pickFolder(t("workspace.cloneInto"));
    if (dir) setParent(dir);
  };

  const start = async () => {
    if (!parent) return;
    const chosen = (repos.data ?? []).filter((r) => picked.has(r.fullName));
    setStates(Object.fromEntries(chosen.map((r) => [r.fullName, "queued" as CloneState])));
    const c = (await getBackend()).commands;
    let failed = 0;
    await runPool(chosen, 2, async (r) => {
      setStates((s) => ({ ...s, [r.fullName]: "running" }));
      const url = (ssh && r.cloneSsh) || r.cloneHttps;
      try {
        const info = unwrap(
          await c.cloneRepository({
            opId: `clone-ws-${Date.now().toString(36)}-${counter++}`,
            url,
            destination: joinPath(parent, repoNameFromUrl(url)),
            depth: null,
          }),
        );
        unwrap(await c.setRecentRepoFolder(info.path, folder));
        setStates((s) => ({ ...s, [r.fullName]: "done" }));
      } catch (e) {
        failed++;
        setStates((s) => ({ ...s, [r.fullName]: { failed: errorMessage(e) } }));
      }
    });
    await qc.invalidateQueries({ queryKey: RECENT_KEY });
    onCloned();
    if (failed === 0) {
      toast.success(t("workspace.cloned", { count: chosen.length, folder }));
      onClose();
    } else toast.error(t("workspace.someFailed", { count: failed }));
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      locked={running}
      icon={<Download size={16} />}
      title={t("workspace.cloneTitle", { folder })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={running}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => void start()} disabled={running || picked.size === 0 || !parent}>
            {t("workspace.cloneCount", { count: picked.size })}
          </Button>
        </>
      }
    >
      {!account ? (
        <p className="text-fg-2">{t("workspace.noAccount")}</p>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            {accounts.length > 1 && (
              <select
                value={account.id}
                onChange={(e) => {
                  setAccountId(Number(e.target.value));
                  setPicked(new Set());
                }}
                className={`${inputClass} h-7 w-auto min-w-0 py-0`}
                aria-label={t("clone.account")}
                disabled={running}
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.login} · {PROVIDER_NAMES[a.kind]}
                  </option>
                ))}
              </select>
            )}
            <label className="ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap text-fg-2">
              <input
                type="checkbox"
                checked={ssh}
                onChange={(e) => setSsh(e.target.checked)}
                disabled={running}
              />
              {t("workspace.useSsh")}
            </label>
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
                disabled={running}
              />
            </label>
            <ul className="max-h-64 overflow-y-auto py-1" aria-busy={repos.isPending}>
              {repos.isPending && (
                <li className="px-3 py-2 text-fg-3">{t("workspace.loadingRepos")}</li>
              )}
              {repos.isError && (
                <li className="px-3 py-2 text-danger">{errorMessage(repos.error)}</li>
              )}
              {repos.isSuccess && offered.length === 0 && (
                <li className="px-3 py-2 text-fg-3">{t("workspace.nothingToClone")}</li>
              )}
              {offered.map((r) => {
                const st = states?.[r.fullName];
                return (
                  <li key={r.fullName}>
                    <label className="flex cursor-default items-center gap-2 px-3 py-1 hover:bg-bg-3">
                      <input
                        type="checkbox"
                        checked={picked.has(r.fullName)}
                        onChange={() => toggle(r)}
                        disabled={states !== null}
                      />
                      <span className="truncate font-mono text-[0.923rem]">{r.fullName}</span>
                      {r.private && <Lock size={11} className="shrink-0 text-fg-3" />}
                      <span className="ml-auto flex shrink-0 items-center gap-1">
                        {st === "running" && (
                          <LoaderCircle
                            size={13}
                            className="animate-spin motion-reduce:animate-none"
                          />
                        )}
                        {st === "done" && <CircleCheck size={13} className="text-success" />}
                        {typeof st === "object" && (
                          <span className="flex items-center gap-1 text-danger" title={st.failed}>
                            <CircleAlert size={13} /> {t("workspace.run.failed")}
                          </span>
                        )}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void chooseParent()}
              disabled={running}
            >
              <FolderOpen size={14} /> {t("workspace.chooseFolder")}
            </Button>
            <span
              className="min-w-0 truncate font-mono text-[0.885rem] text-fg-2"
              title={parent ?? ""}
            >
              {parent ?? t("workspace.noFolder")}
            </span>
          </div>
        </div>
      )}
    </Dialog>
  );
}
