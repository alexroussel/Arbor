import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { getBackend, unwrap, type Profile, type Profiles } from "../../ipc";
import { toast } from "../../components/Toaster";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";

const KEY = ["profiles"] as const;

/** Profiles and the active one, with the actions that change them. */
export function useProfiles() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const query = useQuery({
    queryKey: KEY,
    queryFn: async () => unwrap(await (await getBackend()).commands.listProfiles()),
  });
  const run = async (fn: () => Promise<Profiles>, success?: string) => {
    try {
      const next = await fn();
      qc.setQueryData(KEY, next);
      if (success) toast.success(success);
      return true;
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
      return false;
    }
  };
  const commands = async () => (await getBackend()).commands;
  const profiles = query.data?.profiles ?? [];
  const active = profiles.find((p) => p.id === query.data?.active) ?? null;
  return {
    profiles,
    active,
    async switchTo(id: number | null) {
      const ok = await run(
        async () => unwrap(await (await commands()).setActiveProfile(id)),
        id === null
          ? t("profiles.switchedDefault")
          : t("profiles.switched", { name: profiles.find((p) => p.id === id)?.name ?? "" }),
      );
      // Identity-dependent data ("my commits", signatures…) is read again.
      if (ok) await qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== KEY[0] });
    },
    save: (profile: Profile) =>
      run(async () => unwrap(await (await commands()).saveProfile(profile)), t("profiles.saved")),
    remove: (id: number) =>
      run(async () => unwrap(await (await commands()).deleteProfile(id)), t("profiles.deleted")),
  };
}

export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : ""))
    .toUpperCase()
    .slice(0, 2);
}
