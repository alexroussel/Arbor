import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { Button } from "@arbor/ui";
import { Dialog, Field, inputClass } from "./Dialog";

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

type Request = (ConfirmOptions | PromptOptions) & { resolve: (v: unknown) => void };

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

/** Renders the pending confirm / prompt dialog. Mount once. */
export function DialogHost() {
  const current = useDialogs((s) => s.current);
  if (!current) return null;
  return <DialogBody key={String(current.title)} request={current} />;
}

function DialogBody({ request }: { request: Request }) {
  const { t } = useTranslation();
  const [value, setValue] = useState(request.kind === "prompt" ? (request.initial ?? "") : "");
  const [secondary, setSecondary] = useState(
    request.kind === "prompt" ? (request.secondary?.initial ?? "") : "",
  );
  const close = (result: unknown) => {
    useDialogs.getState().set(null);
    request.resolve(result);
  };
  const error = request.kind === "prompt" && value ? (request.validate?.(value) ?? null) : null;
  const ready =
    request.kind === "prompt"
      ? value.trim().length > 0 &&
        !error &&
        (!request.secondary?.required || secondary.trim().length > 0)
      : !request.typeToConfirm || value === request.typeToConfirm;
  const submit = () => {
    if (!ready) return;
    close(request.kind === "prompt" ? { value: value.trim(), secondary: secondary.trim() } : true);
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && close(request.kind === "prompt" ? null : false)}
      title={request.title}
      footer={
        <>
          <Button variant="ghost" onClick={() => close(request.kind === "prompt" ? null : false)}>
            {t("common.cancel")}
          </Button>
          <Button
            variant={request.kind === "confirm" && request.danger ? "danger" : "primary"}
            disabled={!ready}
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
            <Field label={request.label} hint={error ?? undefined}>
              <input
                autoFocus
                className={inputClass}
                value={value}
                placeholder={request.placeholder}
                onChange={(e) => setValue(e.target.value)}
              />
            </Field>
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
