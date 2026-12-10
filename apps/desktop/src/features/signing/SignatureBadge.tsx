import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ShieldAlert, ShieldCheck, ShieldQuestion } from "lucide-react";
import { getBackend, unwrap, type Signature } from "../../ipc";
import { Tip } from "../../components/Tip";

const STYLE: Record<
  Exclude<Signature["status"], "unsigned">,
  { icon: typeof ShieldCheck; cls: string }
> = {
  verified: {
    icon: ShieldCheck,
    cls: "text-success bg-[color-mix(in_oklab,var(--success)_14%,transparent)]",
  },
  unverified: { icon: ShieldQuestion, cls: "text-fg-1 bg-bg-3" },
  expired: {
    icon: ShieldAlert,
    cls: "text-warning bg-[color-mix(in_oklab,var(--warning)_14%,transparent)]",
  },
  bad: {
    icon: ShieldAlert,
    cls: "text-danger bg-[color-mix(in_oklab,var(--danger)_14%,transparent)]",
  },
  revoked: {
    icon: ShieldAlert,
    cls: "text-danger bg-[color-mix(in_oklab,var(--danger)_14%,transparent)]",
  },
};

/** "Verified" / "Unverified" / … pill for a signed commit; nothing for an unsigned one. */
export function SignatureBadge({ path, sha }: { path: string; sha: string }) {
  const { t } = useTranslation();
  const { data } = useQuery({
    queryKey: ["signature", path, sha],
    queryFn: async () => unwrap(await (await getBackend()).commands.commitSignature(path, sha)),
    staleTime: 5 * 60_000,
  });
  if (!data || data.status === "unsigned") return null;
  const { icon: Icon, cls } = STYLE[data.status];
  const details = [
    data.format && t(`signing.formats.${data.format}`),
    data.signer && t("signing.signer", { name: data.signer }),
    data.key && t("signing.key", { key: data.key }),
  ].filter(Boolean);
  return (
    <Tip
      label={
        <span className="block max-w-72">
          <span className="block">{t(`signing.statusHint.${data.status}`)}</span>
          {details.map((d) => (
            <span key={d as string} className="block break-all text-fg-2">
              {d}
            </span>
          ))}
        </span>
      }
    >
      <span
        className={`inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-1.5 text-[0.846rem] font-medium ${cls}`}
        data-testid="signature-badge"
      >
        <Icon size={12} /> {t(`signing.status.${data.status}`)}
      </span>
    </Tip>
  );
}
