import { useEffect, useState } from "react";
import i18n from "../../i18n";
import { confirmDialog } from "../../components/Prompt";
import { getBackend } from "../../ipc";
import { registerCommand } from "../../lib/commands";
import { CloneDialog } from "../welcome/CloneDialog";
import { useOpenRepository } from "../welcome/useRepoActions";

/**
 * Opens what was asked from outside the app: folders from the command line or the file
 * explorer, and `arbor://` links. A folder chosen by a link is opened only once the user
 * agrees, and a clone link only fills the clone dialog: nothing is downloaded until the
 * user picks a folder and confirms.
 */
export function OpenRequests() {
  const openRepository = useOpenRepository();
  const open = openRepository.mutate;
  const [clone, setClone] = useState<{ id: number; url: string } | null>(null);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const take = async () => {
      const backend = await getBackend();
      // Taken requests are always handled: under StrictMode the first effect is disposed
      // while its take may already have emptied the queue.
      for (const request of await backend.commands.takeOpenRequests()) {
        if (request.kind === "open") {
          if (!request.fromLink) open(request.path);
          else if (await confirmLinkedFolder(request.path)) open(request.path);
        } else setClone({ id: Date.now(), url: request.url });
      }
    };
    void (async () => {
      const backend = await getBackend();
      const off = await backend.onOpenRequested(() => void take());
      if (disposed) off();
      else unlisten = off;
      // Requests sent before this listener existed (e.g. the folder Arbor was started with).
      await take();
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [open]);

  // File > Clone opens the same dialog, empty.
  useEffect(
    () =>
      registerCommand({
        id: "repo.clone",
        titleKey: "commands.cloneRepo",
        run: () => setClone({ id: Date.now(), url: "" }),
      }),
    [],
  );

  if (!clone) return null;
  return (
    <CloneDialog
      key={clone.id}
      open
      initialUrl={clone.url}
      onOpenChange={(next) => {
        if (!next) setClone(null);
      }}
    />
  );
}

function confirmLinkedFolder(path: string): Promise<boolean> {
  return confirmDialog({
    title: i18n.t("launch.openTitle"),
    body: (
      <>
        <p>{i18n.t("launch.openBody")}</p>
        <p className="mt-2 font-mono break-all text-fg-1">{path}</p>
      </>
    ),
    confirm: i18n.t("launch.open"),
  });
}
