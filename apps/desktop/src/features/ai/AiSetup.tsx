import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Download, Gauge, Loader2, X } from "lucide-react";
import { Button } from "@arbor/ui";
import { toast } from "../../components/Toaster";
import { AI_TASKS, useUi } from "../../app/store";
import { getBackend, IpcFailure, unwrap, type AiModel, type LatencyResult } from "../../ipc";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import { aiStatusKey, gb, memoryGb, Row, SectionTitle, selectClass } from "./parts";

const cancelled = (e: unknown) => e instanceof IpcFailure && e.code === "cancelled";
const cancel = (opId: string) => void getBackend().then((b) => b.commands.cancelOperation(opId));
const seconds = (ms: number) => (ms / 1000).toFixed(1);
const newOpId = (prefix: string) => `${prefix}-${Date.now().toString(36)}`;

/** Times a short answer of the default model. */
export function LatencyRow() {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const { aiProvider, aiModel } = useUi();
  const [running, setRunning] = useState<string | null>(null);
  const [result, setResult] = useState<{ model: string; value: LatencyResult | string }>();

  const run = async () => {
    const opId = newOpId("ai-latency");
    setRunning(opId);
    try {
      const b = await getBackend();
      setResult({
        model: aiModel,
        value: unwrap(await b.commands.aiLatency(opId, aiProvider, aiModel)),
      });
    } catch (e) {
      setResult(cancelled(e) ? undefined : { model: aiModel, value: errorMessage(e) });
    } finally {
      setRunning(null);
    }
  };

  const shown = result?.model === aiModel ? result.value : undefined;
  return (
    <Row
      label={t("ai.latency")}
      hint={
        running ? (
          t("ai.latencyRunning")
        ) : typeof shown === "string" ? (
          <span className="text-danger">{shown}</span>
        ) : shown ? (
          <span data-testid="ai-latency">
            {shown.tokensPerSecond != null
              ? t("ai.latencyResult", {
                  first: seconds(shown.firstTokenMs),
                  speed: Math.round(shown.tokensPerSecond),
                })
              : t("ai.latencyResultNoSpeed", {
                  first: seconds(shown.firstTokenMs),
                  total: seconds(shown.totalMs),
                })}
          </span>
        ) : (
          t("ai.latencyHint")
        )
      }
    >
      {running ? (
        <Button size="sm" variant="ghost" onClick={() => cancel(running)}>
          <Loader2 size={13} className="animate-spin" />
          {t("common.cancel")}
        </Button>
      ) : (
        <Button size="sm" variant="ghost" disabled={!aiModel} onClick={() => void run()}>
          <Gauge size={13} />
          {t("ai.latencyRun")}
        </Button>
      )}
    </Row>
  );
}

/** Lets each AI feature use its own model. */
export function TaskModels({ models }: { models: AiModel[] }) {
  const { t } = useTranslation();
  const { aiModel, aiTaskModels, setAiTaskModel } = useUi();
  return (
    <>
      <SectionTitle>{t("ai.perTask")}</SectionTitle>
      {AI_TASKS.map((task) => {
        const chosen = aiTaskModels[task] ?? "";
        return (
          <Row key={task} label={t(`ai.tasks.${task}`)}>
            <select
              aria-label={t(`ai.tasks.${task}`)}
              className={selectClass}
              value={chosen}
              onChange={(e) => setAiTaskModel(task, e.target.value || null)}
            >
              <option value="">{t("ai.sameAsDefault", { name: aiModel })}</option>
              {models.map((m) => (
                <option key={m.name} value={m.name}>
                  {m.name}
                </option>
              ))}
              {chosen && !models.some((m) => m.name === chosen) && (
                <option value={chosen}>{t("ai.notInstalled", { name: chosen })}</option>
              )}
            </select>
          </Row>
        );
      })}
    </>
  );
}

/** Recommended Ollama models for this computer's memory, with download progress. */
export function ModelInstaller({ installed }: { installed: string[] }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const qc = useQueryClient();
  const aiProvider = useUi((s) => s.aiProvider);
  const op = useUi((s) => s.op);
  const suggestions = useQuery({
    queryKey: ["ai-suggestions"],
    queryFn: async () => (await getBackend()).commands.aiSuggestions(),
    staleTime: Infinity,
  });
  const [running, setRunning] = useState<{ model: string; opId: string } | null>(null);
  const progress = running && op?.opId === running.opId ? op : null;

  const install = async (model: string) => {
    const opId = newOpId("ai-pull");
    setRunning({ model, opId });
    try {
      unwrap(await (await getBackend()).commands.aiPullModel(opId, aiProvider, model));
      await qc.invalidateQueries({ queryKey: aiStatusKey(aiProvider.kind, aiProvider.url) });
      toast.success(t("ai.installed", { name: model }));
    } catch (e) {
      if (!cancelled(e)) toast.error(errorMessage(e), fixFor(e));
    } finally {
      setRunning(null);
    }
  };

  const memory = suggestions.data?.memory;
  return (
    <>
      <SectionTitle>{t("ai.install")}</SectionTitle>
      <p className="pb-1 text-[0.885rem] text-fg-2">
        {memory != null ? t("ai.memory", { memory: memoryGb(memory) }) : t("ai.memoryUnknown")}
      </p>
      {(suggestions.data?.models ?? []).map((s) => {
        const has = installed.includes(s.name);
        const mine = running?.model === s.name;
        return (
          <Row
            key={s.name}
            label={
              <span className="flex items-center gap-2">
                <span className="font-mono">{s.name}</span>
                {s.recommended && (
                  <span className="rounded-full bg-accent/15 px-1.5 text-[0.8rem] text-accent">
                    {t("ai.recommended")}
                  </span>
                )}
              </span>
            }
            hint={
              mine && progress ? (
                <span className="flex items-center gap-2">
                  <span className="h-1.5 w-40 overflow-hidden rounded-full bg-bg-3">
                    <span
                      className="block h-full bg-accent transition-[width] duration-150"
                      style={{ width: `${progress.percent ?? 0}%` }}
                    />
                  </span>
                  <span data-testid="ai-pull-progress">{progress.line || progress.phase}</span>
                </span>
              ) : (
                <span className={s.fits ? "" : "text-warning"}>
                  {t(s.fits ? "ai.suggestionHint" : "ai.tooLarge", {
                    download: gb(s.download),
                    memory: memoryGb(s.minMemory),
                  })}
                </span>
              )
            }
          >
            {has ? (
              <span className="flex items-center gap-1 text-fg-2">
                <Check size={13} className="text-success" />
                {t("ai.isInstalled")}
              </span>
            ) : mine ? (
              <Button size="sm" variant="ghost" onClick={() => cancel(running.opId)}>
                <X size={13} />
                {t("common.cancel")}
              </Button>
            ) : (
              <Button
                size="sm"
                variant={s.recommended ? "primary" : "ghost"}
                disabled={running !== null}
                onClick={() => void install(s.name)}
              >
                <Download size={13} />
                {t("ai.installButton")}
              </Button>
            )}
          </Row>
        );
      })}
    </>
  );
}
