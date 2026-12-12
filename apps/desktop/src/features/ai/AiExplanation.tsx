import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sparkles, X } from "lucide-react";
import type { AiRequest } from "../../ipc";
import { renderMarkdown } from "../../lib/markdown";
import { AiWriteButton } from "./AiWriteButton";
import { stripThinking } from "./commitMessage";
import { useAiWriter } from "./useAiWriter";

/** Explanations already written in this session, by repository, request and model. */
const written = new Map<string, string>();

/** "Explain with AI" button and the explanation it streams, rendered as Markdown. */
export function AiExplanation({ path, request }: { path: string; request: AiRequest }) {
  const { t } = useTranslation();
  const writer = useAiWriter("explain");
  const key = `${path}\n${JSON.stringify(request)}\n${writer.model}`;
  const [text, setText] = useState(() => written.get(key) ?? "");
  const [open, setOpen] = useState(() => written.has(key));

  if (!writer.available) return null;

  const explain = async () => {
    setOpen(true);
    setText("");
    const answer = await writer.run(path, request, (raw) =>
      setText(stripThinking(raw).trimStart()),
    );
    if (answer) {
      written.set(key, answer.text);
      setText(answer.text);
    } else {
      setText("");
      setOpen(false);
    }
  };

  if (!open)
    return (
      <AiWriteButton
        running={false}
        onRun={() => void explain()}
        onStop={writer.stop}
        label={t("ai.explain")}
        hint={t("ai.explainHint", { model: writer.model })}
        className="-ml-1.5 mt-2 h-6"
        testId="ai-explain"
      />
    );

  return (
    <section
      className="mt-3 rounded-ui bg-bg-2 px-3 py-2.5 text-fg-1"
      aria-live="polite"
      data-testid="ai-explanation"
    >
      <div className="mb-1.5 flex items-center gap-1.5 text-[0.846rem] font-semibold uppercase tracking-wide text-fg-2">
        <Sparkles size={12} className="text-accent" />
        <span className="flex-1">{t("ai.explanation")}</span>
        {writer.running ? (
          <AiWriteButton running onRun={() => {}} onStop={writer.stop} hint="" />
        ) : (
          <>
            <AiWriteButton
              running={false}
              onRun={() => void explain()}
              onStop={writer.stop}
              label={t("ai.explainAgain")}
              hint={t("ai.explainHint", { model: writer.model })}
            />
            <button
              type="button"
              aria-label={t("common.close")}
              onClick={() => setOpen(false)}
              className="rounded-ui p-0.5 hover:bg-bg-3 hover:text-fg-0"
            >
              <X size={12} />
            </button>
          </>
        )}
      </div>
      {text ? (
        <div className="leading-relaxed">{renderMarkdown(text)}</div>
      ) : (
        <div className="text-fg-2">{t("ai.thinking")}</div>
      )}
      <div className="mt-1.5 text-[0.846rem] text-fg-3">
        {t("ai.writtenBy", { model: writer.model })}
      </div>
    </section>
  );
}
