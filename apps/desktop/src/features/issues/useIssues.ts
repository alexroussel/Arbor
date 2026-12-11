import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { getBackend, unwrap, type Issue } from "../../ipc";

export const issueRepoKey = (path: string) => ["issue-repo", path] as const;
export const issuesKey = (path: string) => ["issues", path] as const;
export const issueLinksKey = (path: string) => ["issue-links", path] as const;

const NONE: Issue[] = [];
const NO_LINKS: [string, number][] = [];

/** The GitHub or GitLab project behind the remotes and its open issues. */
export function useIssues(path: string) {
  const repo = useQuery({
    queryKey: issueRepoKey(path),
    queryFn: async () => unwrap(await (await getBackend()).commands.issueRepo(path)),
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

/**
 * `feature/<number>-<short-title>`: the title lowercased, ASCII letters and digits only,
 * at most five words and 40 characters.
 */
export function branchNameForIssue(number: number, title: string, prefix = "feature/") {
  const words = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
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
  return `${prefix}${number}${slug ? `-${slug}` : ""}`;
}

/**
 * The issue number a branch was started for: its recorded link, else a number right after a
 * `/` or at the start followed by `-` (`feature/123-title`, `123-title`).
 */
export function issueNumberOfBranch(branch: string, links: [string, number][]) {
  const linked = links.find(([b]) => b === branch);
  if (linked) return linked[1];
  const m = /(?:^|\/)(\d{1,7})-[^/]*$/.exec(branch);
  return m ? Number(m[1]) : null;
}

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
