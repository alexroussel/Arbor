/** Opens an external URL in the user's browser (Tauri opener plugin, or window.open in mock mode). */
export async function openExternal(url: string): Promise<void> {
  if (!/^https:\/\//.test(url)) throw new Error(`refusing to open non-https URL: ${url}`);
  if ("__TAURI_INTERNALS__" in window) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

/** Shows a folder in the OS file manager (no-op with a console note in mock mode). */
export async function revealInFileManager(path: string): Promise<void> {
  if ("__TAURI_INTERNALS__" in window) {
    const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
    await revealItemInDir(path);
  } else {
    console.info(`reveal in file manager: ${path}`);
  }
}
