import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { Button } from "@arbor/ui";
import { Dialog, Field, inputClass } from "./Dialog";
import type { AiRequest } from "../ipc";
import { AiWriteButton } from "../features/ai/AiWriteButton";
import { readCommitMessage } from "../features/ai/commitMessage";
import { useAiWriter } from "../features/ai/useAiWriter";

interface ConfirmOptions {
  kind: "confirm";
  title: ReactNode;
  body?: ReactNode;
  confirm: string;
  danger?: boolean;
  /** Text the user must type to enable the confirm button (double confirmation). */
  typeToConfirm?: string;
}

interface PromptOptions {
  kind: "prompt";
  title: ReactNode;
  body?: ReactNode;
  label: string;
  initial?: string;
  placeholder?: string;
  confirm: string;
  validate?: (value: string) => string | null;
  /** Values offered while typing. */
  suggestions?: string[];
  /** Lets the local AI model write the value. */
  ai?: { path: string; request: AiRequest };
  /** Optional second, multi-line field (e.g. a tag message). */
  secondary?: {
    label: string;
    placeholder?: string;
    initial?: string;
    /** A one-line input instead of a text area. */
    singleLine?: boolean;
    /** The confirm button stays disabled while this field is empty. */
    required?: boolean;
  };
}

interface ChoiceOption {
  value: string;
  label: string;
  hint?: ReactNode;
  /** The confirm button turns red while this option is selected. */
  danger?: boolean;
}

interface ChoiceOptions {
  kind: "choice";
  title: ReactNode;
  body?: ReactNode;
  options: ChoiceOption[];
  initial: string;
  confirm: string;
}

type Request = (ConfirmOptions | PromptOptions | ChoiceOptions) & {
  resolve: (v: unknown) => void;
};

const useDialogs = create<{ current: Request | null; set: (r: Request | null) => void }>((set) => ({
  current: null,
  set: (current) => set({ current }),
}));

/** Asks for confirmation; resolves `true` when confirmed. */
export function confirmDialog(options: Omit<ConfirmOptions, "kind">): Promise<boolean> {
  return new Promise((resolve) =>
    useDialogs.getState().set({ kind: "confirm", ...options, resolve: (v) => resolve(v === true) }),
  );
}

/** Asks for a value; resolves `null` when cancelled. */
export function promptDialog(
  options: Omit<PromptOptions, "kind">,
): Promise<{ value: string; secondary: string } | null> {
  return new Promise((resolve) =>
    useDialogs.getState().set({
      kind: "prompt",
      ...options,
      resolve: (v) => resolve((v as { value: string; secondary: string } | null) ?? null),
    }),
  );
}

/** Asks to pick one of `options`; resolves the chosen value, or `null` when cancelled. */
export function choiceDialog(options: Omit<ChoiceOptions, "kind">): Promise<string | null> {
  return new Promise((resolve) =>
    useDialogs.getState().set({
      kind: "choice",
      ...options,
      resolve: (v) => resolve(typeof v === "string" ? v : null),
    }),
  );
}

/** Renders the pending confirm / prompt / choice dialog. Mount once. */
export function DialogHost() {
  const current = useDialogs((s) => s.current);
  if (!current) return null;
  return <DialogBody key={String(current.title)} request={current} />;
}

function DialogBody({ request }: { request: Request }) {
  const { t } = useTranslation();
  const [value, setValue] = useState(
    request.kind === "prompt"
      ? (request.initial ?? "")
      : request.kind === "choice"
        ? request.initial
        : "",
  );
  const [secondary, setSecondary] = useState(
    request.kind === "prompt" ? (request.secondary?.initial ?? "") : "",
  );
  const writer = useAiWriter("commit");
  const ai = request.kind === "prompt" ? request.ai : undefined;
  const write = async () => {
    if (!ai) return;
    const before = value;
    const answer = await writer.run(ai.path, ai.request, (text) => {
      const summary = readCommitMessage(text).summary;
      if (summary) setValue(summary);
    });
    setValue(answer?.title || before);
  };
  const close = (result: unknown) => {
    if (writer.running) writer.stop();
    useDialogs.getState().set(null);
    request.resolve(result);
  };
  const error = request.kind === "prompt" && value ? (request.validate?.(value) ?? null) : null;
  const ready =
    request.kind === "choice"
      ? request.options.some((o) => o.value === value)
      : request.kind === "prompt"
        ? value.trim().length > 0 &&
          !error &&
          (!request.secondary?.required || secondary.trim().length > 0)
        : !request.typeToConfirm || value === request.typeToConfirm;
  const submit = () => {
    if (!ready || writer.running) return;
    close(
      request.kind === "prompt"
        ? { value: value.trim(), secondary: secondary.trim() }
        : request.kind === "choice"
          ? value
          : true,
    );
  };
  const cancelled = request.kind === "confirm" ? false : null;
  const danger =
    request.kind === "choice"
      ? request.options.some((o) => o.value === value && o.danger)
      : request.kind === "confirm" && request.danger;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && close(cancelled)}
      title={request.title}
      footer={
        <>
          <Button variant="ghost" onClick={() => close(cancelled)}>
            {t("common.cancel")}
          </Button>
          <Button
            variant={danger ? "danger" : "primary"}
            disabled={!ready || writer.running}
            onClick={submit}
          >
            {request.confirm}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {request.body && <div className="mb-3.5 text-fg-1">{request.body}</div>}
        {request.kind === "prompt" && (
          <>
            <div className="relative">
              {ai && writer.available && (
                <AiWriteButton
                  running={writer.running}
                  onRun={() => void write()}
                  onStop={writer.stop}
                  hint={t("ai.writeHint", { model: writer.model })}
                  className="absolute right-0 top-0 text-[0.923rem]"
                  testId="ai-write-prompt"
                />
              )}
              <Field label={request.label} hint={error ?? undefined}>
                <input
                  autoFocus
                  className={inputClass}
                  value={value}
                  readOnly={writer.running}
                  placeholder={request.placeholder}
                  list={request.suggestions?.length ? "prompt-suggestions" : undefined}
                  onChange={(e) => setValue(e.target.value)}
                />
                {request.suggestions && request.suggestions.length > 0 && (
                  <datalist id="prompt-suggestions">
                    {request.suggestions.map((s) => (
                      <option key={s} value={s} />
                    ))}
                  </datalist>
                )}
              </Field>
            </div>
            {request.secondary && (
              <Field label={request.secondary.label}>
                {request.secondary.singleLine ? (
                  <input
                    className={inputClass}
                    value={secondary}
                    placeholder={request.secondary.placeholder}
                    onChange={(e) => setSecondary(e.target.value)}
                  />
                ) : (
                  <textarea
                    className={`${inputClass} h-20 resize-none py-1.5`}
                    value={secondary}
                    placeholder={request.secondary.placeholder}
                    onChange={(e) => setSecondary(e.target.value)}
                  />
                )}
              </Field>
            )}
          </>
        )}
        {request.kind === "choice" && (
          <div role="radiogroup" className="space-y-1.5">
            {request.options.map((o) => (
              <label
                key={o.value}
                className={`flex cursor-pointer gap-2.5 rounded-ui p-2 ring-1 ${
                  value === o.value
                    ? "bg-bg-3 ring-[var(--accent)]"
                    : "ring-[var(--border)] hover:bg-bg-3"
                }`}
              >
                <input
                  type="radio"
                  name="choice"
                  className="mt-0.5 accent-[var(--accent)]"
                  checked={value === o.value}
                  onChange={() => setValue(o.value)}
                />
                <span className="min-w-0">
                  <span className="block font-medium text-fg-0">{o.label}</span>
                  {o.hint && <span className="block text-fg-2">{o.hint}</span>}
                </span>
              </label>
            ))}
          </div>
        )}
        {request.kind === "confirm" && request.typeToConfirm && (
          <Field label={t("common.typeToConfirm", { text: request.typeToConfirm })}>
            <input
              autoFocus
              className={inputClass}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </Field>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
