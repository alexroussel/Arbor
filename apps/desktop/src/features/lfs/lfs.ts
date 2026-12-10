export const lfsKey = (path: string) => ["lfs", path] as const;

/** LFS pattern for a file: its extension (`*.psd`), or the file itself. */
export function lfsPatternFor(path: string): string {
  const name = path.split("/").at(-1) ?? path;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `*${name.slice(dot)}` : path;
}
