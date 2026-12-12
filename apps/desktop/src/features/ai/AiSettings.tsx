import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Monitor, Network, RefreshCw, XCircle } from "lucide-react";
import { Button } from "@arbor/ui";
import { inputClass } from "../../components/Dialog";
import { AI_DEFAULT_URL, useUi } from "../../app/store";
import { getBackend, unwrap, type AiModel, type AiProviderKind, type HostScope } from "../../ipc";
import { useErrorMessage } from "../welcome/useRepoActions";

export const aiStatusKey = (kind: AiProviderKind, url: string) => ["ai-status", kind, url] as const;

/** Server version and installed models; only asked once AI is on and the URL is acceptable. */
export function useAiStatus(enabled = true) {
  const { aiEnabled, aiProvider } = useUi();
  const scope = useHostScope(aiProvider.url);
  return useQuery({
    queryKey: aiStatusKey(aiProvider.kind, aiProvider.url),
    queryFn: async () => {
      const status = unwrap(await (await getBackend()).commands.aiStatus(aiProvider));
      // Use the first installed model until the user picks one, or when theirs is gone
      // (another server, a removed model).
      const ui = useUi.getState();
      const first = status.models[0];
      if (first && !status.models.some((m) => m.name === ui.aiModel)) ui.setAiModel(first.name);
      return status;
    },
    enabled: enabled && aiEnabled && scope !== undefined && acceptable(scope),
    retry: false,
    staleTime: 30_000,
  });
}

/** Scope of `url`; undefined until it is known for this very URL. */
function useHostScope(url: string) {
  const [judged, setJudged] = useState<{ url: string; scope: HostScope }>();
  useEffect(() => {
    let live = true;
    void getBackend()
      .then((b) => b.commands.aiHostScope(url))
      .then((scope) => live && setJudged({ url, scope }));
    return () => {
      live = false;
    };
  }, [url]);
  return judged?.url === url ? judged.scope : undefined;
}

const acceptable = (scope: HostScope) => scope !== "public" && scope !== "invalid";

const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

export const modelLabel = (m: AiModel) =>
  [m.name, m.parameterSize, m.size != null ? gb(m.size) : null].filter(Boolean).join(" · ");

function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-12 items-center gap-4 border-b border-[var(--border)] py-2">
      <div className="min-w-0 flex-1">
        <div className="text-fg-0">{label}</div>
        {hint && <div className="text-[0.885rem] text-fg-2">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

const selectClass =
  "h-7 min-w-40 max-w-72 rounded-ui bg-bg-1 px-2 text-fg-0 ring-1 ring-line outline-none focus:ring-accent";

function ScopeNote({ scope }: { scope: HostScope | undefined }) {
  const { t } = useTranslation();
  if (!scope) return null;
  const [Icon, tone] =
    scope === "loopback"
      ? [Monitor, "text-fg-2"]
      : scope === "private"
        ? [Network, "text-fg-2"]
        : scope === "name"
          ? [AlertTriangle, "text-warning"]
          : [XCircle, "text-danger"];
  return (
    <span data-testid="ai-scope" className={`flex items-start gap-1.5 ${tone}`}>
      <Icon size={13} className="mt-[3px] shrink-0" />
      {t(`ai.scope.${scope}`)}
    </span>
  );
}

/** Preferences > AI. */
export function AiSettings() {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const ui = useUi();
  const { aiProvider } = ui;
  // What the user is typing; dropped when the saved address changes.
  const [edit, setEdit] = useState<{ base: string; value: string } | null>(null);
  const draft = edit?.base === aiProvider.url ? edit.value : aiProvider.url;
  const setDraft = (value: string) => setEdit({ base: aiProvider.url, value });
  const scope = useHostScope(aiProvider.url);
  const status = useAiStatus();
  const models = status.data?.models ?? [];

  const commitUrl = () => {
    const url = draft.trim();
    if (url && url !== aiProvider.url) ui.setAiProvider({ ...aiProvider, url });
    setEdit(null);
  };

  return (
    <div>
      <Row label={t("ai.enable")} hint={t("ai.enableHint")}>
        <button
          role="switch"
          aria-checked={ui.aiEnabled}
          aria-label={t("ai.enable")}
          onClick={() => ui.setAiEnabled(!ui.aiEnabled)}
          className={`relative h-[18px] w-8 shrink-0 rounded-full transition-colors duration-150 ${
            ui.aiEnabled ? "bg-accent" : "bg-bg-4"
          }`}
        >
          <span
            className={`absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white shadow transition-[left] duration-150 ${
              ui.aiEnabled ? "left-[16px]" : "left-[2px]"
            }`}
          />
        </button>
      </Row>

      {ui.aiEnabled && (
        <>
          <Row label={t("ai.provider")} hint={t(`ai.providerHint.${aiProvider.kind}`)}>
            <select
              aria-label={t("ai.provider")}
              className={selectClass}
              value={aiProvider.kind}
              onChange={(e) => {
                const kind = e.target.value as AiProviderKind;
                // Follow the default URL unless the user typed their own.
                const url =
                  aiProvider.url === AI_DEFAULT_URL[aiProvider.kind]
                    ? AI_DEFAULT_URL[kind]
                    : aiProvider.url;
                ui.setAiProvider({ kind, url });
              }}
            >
              <option value="ollama">Ollama</option>
              <option value="openAiCompatible">{t("ai.openAiCompatible")}</option>
            </select>
          </Row>

          <Row label={t("ai.url")} hint={<ScopeNote scope={scope} />}>
            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                commitUrl();
              }}
            >
              <input
                aria-label={t("ai.url")}
                spellCheck={false}
                className={`${inputClass} h-7 w-64 font-mono`}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commitUrl}
                onKeyDown={(e) => e.key === "Escape" && setEdit(null)}
              />
              {aiProvider.url !== AI_DEFAULT_URL[aiProvider.kind] && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    ui.setAiProvider({ ...aiProvider, url: AI_DEFAULT_URL[aiProvider.kind] })
                  }
                >
                  {t("ai.defaultUrl")}
                </Button>
              )}
            </form>
          </Row>

          <Row
            label={t("ai.server")}
            hint={
              status.isError ? (
                <span data-testid="ai-status" className="text-danger">
                  {errorMessage(status.error)} {aiProvider.kind === "ollama" && t("ai.startOllama")}
                </span>
              ) : status.data ? (
                <span data-testid="ai-status" className="flex items-center gap-1.5">
                  <CheckCircle2 size={13} className="text-success" />
                  {t("ai.connected", {
                    server: status.data.version
                      ? `Ollama ${status.data.version}`
                      : t("ai.openAiCompatible"),
                    count: models.length,
                  })}
                </span>
              ) : status.isFetching ? (
                <span className="inline-block h-3 w-48 animate-pulse rounded bg-bg-3" />
              ) : null
            }
          >
            <Button
              size="sm"
              variant="ghost"
              disabled={status.isFetching || !scope || !acceptable(scope)}
              onClick={() => void status.refetch()}
            >
              <RefreshCw size={13} className={status.isFetching ? "animate-spin" : ""} />
              {t("ai.check")}
            </Button>
          </Row>

          <Row
            label={t("ai.model")}
            hint={
              status.data && models.length === 0
                ? t(`ai.noModels.${aiProvider.kind}`)
                : t("ai.modelHint")
            }
          >
            <select
              aria-label={t("ai.model")}
              className={selectClass}
              disabled={models.length === 0 && !ui.aiModel}
              value={ui.aiModel}
              onChange={(e) => ui.setAiModel(e.target.value)}
            >
              {models.map((m) => (
                <option key={m.name} value={m.name}>
                  {modelLabel(m)}
                </option>
              ))}
              {/* Keep a saved choice visible while the server is away or after a removal. */}
              {ui.aiModel && !models.some((m) => m.name === ui.aiModel) && (
                <option value={ui.aiModel}>
                  {status.data ? t("ai.notInstalled", { name: ui.aiModel }) : ui.aiModel}
                </option>
              )}
            </select>
          </Row>
        </>
      )}
    </div>
  );
}
