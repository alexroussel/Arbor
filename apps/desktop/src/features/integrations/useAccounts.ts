import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { getBackend, unwrap, type Account, type ProviderKind } from "../../ipc";
import { toast } from "../../components/Toaster";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";

export const ACCOUNTS_KEY = ["hosting-accounts"] as const;

/** Connected hosting accounts and the providers that can be connected. */
export function useAccounts() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const accounts = useQuery({
    queryKey: ACCOUNTS_KEY,
    queryFn: async () => unwrap(await (await getBackend()).commands.hostingAccounts()),
  });
  const providers = useQuery({
    queryKey: ["hosting-providers"],
    queryFn: async () => (await getBackend()).commands.hostingProviders(),
    staleTime: Infinity,
  });
  return {
    accounts: accounts.data ?? [],
    loading: accounts.isPending,
    providers: providers.data ?? [],
    /** Records a newly connected account. */
    added(account: Account) {
      qc.setQueryData<Account[]>(ACCOUNTS_KEY, (old = []) => [
        ...old.filter((a) => a.id !== account.id),
        account,
      ]);
      void qc.invalidateQueries({ queryKey: ["hosted-repo"] });
      void qc.invalidateQueries({ queryKey: ["issue-repo"] });
      toast.success(t("integrations.connected", { login: account.login }));
    },
    async signOut(account: Account) {
      try {
        unwrap(await (await getBackend()).commands.hostingSignOut(account.id));
        qc.setQueryData<Account[]>(ACCOUNTS_KEY, (old = []) =>
          old.filter((a) => a.id !== account.id),
        );
        void qc.invalidateQueries({ queryKey: ["hosted-repo"] });
        void qc.invalidateQueries({ queryKey: ["issue-repo"] });
        toast.success(t("integrations.disconnected", { login: account.login }));
      } catch (e) {
        toast.error(errorMessage(e), fixFor(e));
      }
    },
  };
}

export const PROVIDER_NAMES: Record<ProviderKind, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  bitbucket: "Bitbucket Cloud",
  azureDevops: "Azure DevOps",
  gitea: "Gitea / Forgejo",
  jira: "Jira Cloud",
};
