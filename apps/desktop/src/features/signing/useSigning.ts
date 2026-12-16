import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { getBackend, unwrap, type SigningConfig } from "../../ipc";
import { toast } from "../../components/Toaster";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";

export const signingKeysKey = ["signing-keys"] as const;

/** The global signing configuration, the keys available, and a way to change it. */
export function useSigning() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const config = useQuery({
    queryKey: ["signing-config", null],
    queryFn: async () => unwrap(await (await getBackend()).commands.signingConfig(null)),
  });
  const keys = useQuery({
    queryKey: signingKeysKey,
    queryFn: async () => unwrap(await (await getBackend()).commands.signingKeys()),
  });
  const update = async (patch: Partial<SigningConfig>) => {
    const current = config.data;
    if (!current) return;
    try {
      unwrap(
        await (
          await getBackend()
        ).commands.setSigningConfig(null, "global", { ...current, ...patch }),
      );
      toast.success(t("signing.saved"));
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
    }
    // Every repository's effective configuration may have changed.
    await qc.invalidateQueries({ queryKey: ["signing-config"] });
    await qc.invalidateQueries({ queryKey: ["signature"] });
  };
  return { config: config.data, keys: keys.data ?? [], update };
}
