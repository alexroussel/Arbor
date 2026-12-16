import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useUi } from "../../app/store";
import { toast } from "../../components/Toaster";
import { getBackend, IpcFailure, unwrap } from "../../ipc";
import { useDrafts, type Draft } from "../repo/drafts";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import { readCommitMessage } from "./commitMessage";

const newOpId = () => `ai-commit-${Date.now().toString(36)}`;

/** Writes the commit message draft with the local AI model, streaming it into the fields. */
export function useAiCommitMessage(path: string, draftKey: string, amend: boolean) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const aiEnabled = useUi((s) => s.aiEnabled);
  const aiProvider = useUi((s) => s.aiProvider);
  const model = useUi((s) => s.aiTaskModels.commit || s.aiModel);
  const setDraft = useDrafts((s) => s.setDraft);
  const [running, setRunning] = useState<string | null>(null);
  const unlisten = useRef<(() => void) | null>(null);

  const generate = async () => {
    if (running || !model) return;
    const opId = newOpId();
    const previous: Draft | undefined = useDrafts.getState().drafts[draftKey];
    setRunning(opId);
    const backend = await getBackend();
    let answer = "";
    unlisten.current = await backend.onAiText((event) => {
      if (event.opId !== opId) return;
      answer += event.text;
      const message = readCommitMessage(answer);
      if (message.summary) setDraft(draftKey, message);
    });
    try {
      const result = unwrap(
        await backend.commands.aiCommitMessage(opId, path, aiProvider, model, amend),
      );
      setDraft(draftKey, { summary: result.summary, description: result.description });
      const unseen = [...result.omitted.map((f) => f.path), ...result.truncated];
      const message =
        unseen.length > 0
          ? `${t("ai.commitDone", { model })} ${t("ai.commitPartial", {
              count: unseen.length,
              files: unseen.slice(0, 3).join(", "),
            })}`
          : t("ai.commitDone", { model });
      const hadText = !!previous && (previous.summary !== "" || previous.description !== "");
      toast.success(
        message,
        hadText ? { label: t("toolbar.undo"), run: () => setDraft(draftKey, previous) } : undefined,
      );
    } catch (e) {
      // Put back what the user had written.
      setDraft(draftKey, previous ?? null);
      if (!(e instanceof IpcFailure && e.code === "cancelled"))
        toast.error(errorMessage(e), fixFor(e));
    } finally {
      unlisten.current?.();
      unlisten.current = null;
      setRunning(null);
    }
  };

  const stop = () => {
    if (running) void getBackend().then((b) => b.commands.cancelOperation(running));
  };

  return {
    available: aiEnabled && !!model,
    model,
    running: running !== null,
    generate: () => void generate(),
    stop,
  };
}
