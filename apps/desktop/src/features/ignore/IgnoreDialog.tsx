import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { EyeOff } from "lucide-react";
import { Button } from "@arbor/ui";
import { Dialog, Field, inputClass } from "../../components/Dialog";
import { toast } from "../../components/Toaster";
import { getBackend, unwrap, type IgnoreScope } from "../../ipc";
import { statusKey } from "../repo/useRepoData";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";

export const useIgnoreDialog = create<{
  request: { repo: string; pattern: string } | null;
  open: (repo: string, pattern: string) => void;
  close: () => void;
}>((set) => ({
  request: null,
  open: (repo, pattern) => set({ request: { repo, pattern } }),
  close: () => set({ request: null }),
}));

/** Adds `pattern` to the ignore file of `scope`, refreshes the status and says so. */
export function useAddIgnore() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  return async (repo: string, pattern: string, scope: IgnoreScope = "shared") => {
    try {
      const added = unwrap(await (await getBackend()).commands.addIgnore(repo, pattern, scope));
      await qc.invalidateQueries({ queryKey: statusKey(repo) });
      toast.success(
        added
          ? t(scope === "shared" ? "ignore.added" : "ignore.addedLocal", { pattern })
          : t("ignore.already", { pattern }),
      );
      return true;
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
      return false;
    }
  };
}

const PREVIEW = 8;

/** Ignore with a custom pattern, shared or for this clone only, previewing what it hides. */
export function IgnoreDialog() {
  const request = useIgnoreDialog((s) => s.request);
  const close = useIgnoreDialog((s) => s.close);
  return request ? (
    <IgnoreForm key={`${request.repo}:${request.pattern}`} {...request} onClose={close} />
  ) : null;
}

function IgnoreForm({
  repo,
  pattern: initial,
  onClose,
}: {
  repo: string;
  pattern: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const add = useAddIgnore();
  const [pattern, setPattern] = useState(initial);
  const [scope, setScope] = useState<IgnoreScope>("shared");
  const [debounced, setDebounced] = useState(initial);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(pattern.trim()), 200);
    return () => clearTimeout(id);
  }, [pattern]);
  const valid = (p: string) => p !== "" && !p.startsWith("#");
  const preview = useQuery({
    queryKey: ["ignore-preview", repo, debounced],
    queryFn: async () => unwrap(await (await getBackend()).commands.ignorePreview(repo, debounced)),
    enabled: valid(debounced),
  });
  const submit = async () => {
    if (!valid(pattern.trim()) || busy) return;
    setBusy(true);
    if (await add(repo, pattern.trim(), scope)) onClose();
    setBusy(false);
  };
  const files = preview.data ?? [];
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("ignore.title")}
      icon={<EyeOff size={18} className="text-fg-2" />}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={!valid(pattern.trim()) || busy}
            onClick={() => void submit()}
          >
            {t("ignore.confirm")}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={t("ignore.pattern")}>
          <input
            className={`${inputClass} font-mono`}
            value={pattern}
            spellCheck={false}
            onChange={(e) => setPattern(e.target.value)}
          />
          <span className="mt-1 block text-[0.846rem] text-fg-2">{t("ignore.patternHint")}</span>
        </Field>
      </form>
      <div role="radiogroup" aria-label={t("ignore.scope")} className="mb-3.5 space-y-1.5">
        {(["shared", "local"] as const).map((s) => (
          <label key={s} className="flex cursor-default items-start gap-2">
            <input
              type="radio"
              name="ignore-scope"
              className="mt-0.5 accent-[var(--accent)]"
              checked={scope === s}
              onChange={() => setScope(s)}
            />
            <span>
              <span className="block text-fg-0">{t(`ignore.scopes.${s}`)}</span>
              <span className="block font-mono text-[0.846rem] text-fg-2">
                {s === "shared" ? ".gitignore" : ".git/info/exclude"}
              </span>
            </span>
          </label>
        ))}
      </div>
      <div className="rounded-ui bg-bg-1 px-2.5 py-2 text-[0.923rem]">
        <div className="mb-1 text-fg-1">
          {valid(debounced) && preview.isSuccess
            ? t("ignore.matches", { count: files.length })
            : " "}
        </div>
        <ul className="font-mono text-[0.846rem] text-fg-2">
          {files.slice(0, PREVIEW).map((f) => (
            <li key={f} className="truncate">
              {f}
            </li>
          ))}
          {files.length > PREVIEW && <li>{t("ignore.more", { count: files.length - PREVIEW })}</li>}
        </ul>
      </div>
    </Dialog>
  );
}
