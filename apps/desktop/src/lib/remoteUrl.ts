/**
 * Web page of a repository from its remote URL (`git@host:owner/repo.git`,
 * `ssh://git@host:22/owner/repo`, `https://user@host/owner/repo.git`…), or `null` for a
 * local path or a URL that has no web page.
 */
export function webUrl(remote: string): string | null {
  const url = remote.trim();
  let host: string;
  let path: string;
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/)(.+)$/.exec(url);
  if (/^(?:https?|ssh|git):\/\//i.test(url)) {
    let parsed: URL;
    try {
      parsed = new URL(url.replace(/^git:/i, "https:").replace(/^ssh:/i, "https:"));
    } catch {
      return null;
    }
    host = parsed.hostname;
    path = parsed.pathname;
  } else if (scp && !/^[a-z]$/i.test(scp[1] ?? "")) {
    // `C:/repo` is a Windows path, not `host:path`.
    host = scp[1] ?? "";
    path = scp[2] ?? "";
  } else {
    return null;
  }
  path = path
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
  if (!host || !path.includes("/")) return null;
  return `https://${host}/${path}`;
}

/** Link to one commit on the repository's web page. */
export function commitUrl(base: string, sha: string): string {
  // Bitbucket says /commits/; GitHub, GitLab, Gitea and Codeberg say /commit/.
  const segment = new URL(base).hostname.includes("bitbucket") ? "commits" : "commit";
  return `${base}/${segment}/${sha}`;
}
