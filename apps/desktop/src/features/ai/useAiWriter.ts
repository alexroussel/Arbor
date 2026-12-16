import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useUi, type AiTask } from "../../app/store";
import { toast } from "../../components/Toaster";
import { getBackend, IpcFailure, unwrap, type AiAnswer, type AiRequest } from "../../ipc";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";

const newOpId = () => `ai-write-${Date.now().toString(36)}`;

/** Runs one AI writing request at a time, streaming the answer to `onText`. */
export function useAiWriter(task: AiTask) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const aiEnabled = useUi((s) => s.aiEnabled);
  const aiProvider = useUi((s) => s.aiProvider);
  const model = useUi((s) => s.aiTaskModels[task] || s.aiModel);
  const [running, setRunning] = useState<string | null>(null);
  const busy = useRef(false);

  /** Resolves the answer, or `null` when stopped or failed (failures are toasted). */
  const run = async (
    path: string,
    request: AiRequest,
    onText: (answer: string) => void,
  ): Promise<AiAnswer | null> => {
    if (busy.current || !model) return null;
    busy.current = true;
    const opId = newOpId();
    setRunning(opId);
    const backend = await getBackend();
    let answer = "";
    const unlisten = await backend.onAiText((event) => {
      if (event.opId !== opId) return;
      answer += event.text;
      onText(answer);
    });
    try {
      const result = unwrap(await backend.commands.aiWrite(opId, path, aiProvider, model, request));
      const unseen = [...result.omitted.map((f) => f.path), ...result.truncated];
      if (unseen.length > 0)
        toast.success(
          t("ai.commitPartial", { count: unseen.length, files: unseen.slice(0, 3).join(", ") }),
        );
      return result;
    } catch (e) {
      if (!(e instanceof IpcFailure && e.code === "cancelled"))
        toast.error(errorMessage(e), fixFor(e));
      return null;
    } finally {
      unlisten();
      busy.current = false;
      setRunning(null);
    }
  };

  const stop = () => {
    if (running) void getBackend().then((b) => b.commands.cancelOperation(running));
  };

  return { available: aiEnabled && !!model, model, running: running !== null, run, stop };
}
