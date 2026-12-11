import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { getBackend, unwrap, type Issue } from "../../ipc";

export const issueRepoKey = (path: string) => ["issue-repo", path] as const;
export const issuesKey = (path: string) => ["issues", path] as const;
export const issueLinksKey = (path: string) => ["issue-links", path] as const;

const NONE: Issue[] = [];
const NO_LINKS: [string, string][] = [];

/** Where the repository's issues live (Jira project, GitHub or GitLab repo) and the open ones. */
export function useIssues(path: string) {
  const repo = useQuery({
    queryKey: issueRepoKey(path),
    queryFn: async () => unwrap(await (await getBackend()).commands.issueTracker(path)),
    staleTime: 60_000,
  });
  const issues = useQuery({
    queryKey: issuesKey(path),
    queryFn: async () => unwrap(await (await getBackend()).commands.issues(path)),
    enabled: !!repo.data,
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    retry: false,
  });
  const links = useQuery({
    queryKey: issueLinksKey(path),
    queryFn: async () => unwrap(await (await getBackend()).commands.issueLinks(path)),
    staleTime: 30_000,
  });
  return {
    tracker: repo.data ?? null,
    issues: repo.data ? (issues.data ?? NONE) : NONE,
    query: issues,
    links: links.data ?? NO_LINKS,
  };
}

/** How an issue is referred to: `#28` on GitHub and GitLab, its key (`ORC-12`) on Jira. */
export const issueRef = (key: string) => (/^\d+$/.test(key) ? `#${key}` : key);

/**
 * `feature/<key>-<short-title>`: the title lowercased, ASCII letters and digits only,
 * at most five words and 40 characters.
 */
export function branchNameForIssue(key: string, title: string, prefix = "feature/") {
  const words = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, 5);
  let slug = "";
  for (const w of words) {
    const next = slug ? `${slug}-${w}` : w;
    if (next.length > 40) break;
    slug = next;
  }
  return `${prefix}${key}${slug ? `-${slug}` : ""}`;
}

/**
 * The issue a branch was started for: its recorded link, else a key in its last segment —
 * a number followed by `-` (`feature/123-title`), or with Jira a project key and number
 * (`feature/ORC-12-title`, `ORC-12`).
 */
export function issueKeyOfBranch(branch: string, links: [string, string][], jira = false) {
  // A link made for the other kind of tracker (before switching to Jira or back) is ignored.
  const linked = links.find(([b, key]) => b === branch && /^\d+$/.test(key) !== jira);
  if (linked) return linked[1];
  const m = jira
    ? /(?:^|\/)([A-Z][A-Z0-9_]*-\d{1,9})(?:-[^/]*)?$/.exec(branch)
    : /(?:^|\/)(\d{1,7})-[^/]*$/.exec(branch);
  return m?.[1] ?? null;
}

/** The dialog that picks the Jira project of a repository. */
export const useJiraProject = create<{
  open: boolean;
  show: () => void;
  hide: () => void;
}>((set) => ({
  open: false,
  show: () => set({ open: true }),
  hide: () => set({ open: false }),
}));

/** The "new issue" dialog. */
export const useCreateIssue = create<{
  open: boolean;
  show: () => void;
  hide: () => void;
}>((set) => ({
  open: false,
  show: () => set({ open: true }),
  hide: () => set({ open: false }),
}));
