import { create } from "zustand";
import { AnimatePresence, motion } from "motion/react";
import { CircleAlert, CircleCheck, X } from "lucide-react";

export interface Toast {
  id: number;
  kind: "success" | "error";
  message: string;
  action?: ToastAction;
}

/** A button on a toast, such as "Create pull request" after a push. */
export interface ToastAction {
  label: string;
  run: () => void;
}

interface ToastState {
  toasts: Toast[];
  push: (kind: Toast["kind"], message: string, action?: ToastAction) => void;
  dismiss: (id: number) => void;
}

let seq = 0;
export const useToasts = create<ToastState>((set, get) => ({
  toasts: [],
  push: (kind, message, action) => {
    const id = ++seq;
    set({ toasts: [...get().toasts.slice(-3), { id, kind, message, action }] });
    // A toast with a button stays long enough to reach it.
    setTimeout(() => get().dismiss(id), kind === "error" || action ? 7000 : 3500);
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));

export const toast = {
  success: (message: string, action?: ToastAction) =>
    useToasts.getState().push("success", message, action),
  error: (message: string, action?: ToastAction) =>
    useToasts.getState().push("error", message, action),
};

export function Toaster() {
  const toasts = useToasts((s) => s.toasts);
  const dismiss = useToasts((s) => s.dismiss);
  return (
    <div
      // Bottom centre, over the graph: the right corner holds the commit button.
      className="pointer-events-none fixed bottom-10 left-1/2 z-50 flex w-[360px] -translate-x-1/2 flex-col gap-2"
      role="status"
      aria-live="polite"
    >
      <AnimatePresence initial={false}>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            layout
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12 }}
            transition={{ duration: 0.18 }}
            className="pointer-events-auto flex items-start gap-2.5 rounded-ui bg-bg-3 px-3 py-2.5 shadow-ui"
          >
            {t.kind === "success" ? (
              <CircleCheck size={16} className="mt-0.5 shrink-0 text-success" />
            ) : (
              <CircleAlert size={16} className="mt-0.5 shrink-0 text-danger" />
            )}
            <span className="flex-1 text-fg-0">{t.message}</span>
            {t.action && (
              <button
                className="shrink-0 font-medium text-accent hover:underline"
                onClick={() => {
                  t.action?.run();
                  dismiss(t.id);
                }}
              >
                {t.action.label}
              </button>
            )}
            <button
              className="text-fg-2 hover:text-fg-0"
              onClick={() => dismiss(t.id)}
              aria-label="Dismiss"
            >
              <X size={14} />
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
