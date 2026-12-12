/** Removes reasoning blocks; an unfinished one hides everything after it. */
export function stripThinking(answer: string): string {
  let text = answer;
  for (;;) {
    const start = text.indexOf("<think>");
    if (start < 0) return text;
    const end = text.indexOf("</think>", start);
    text = end < 0 ? text.slice(0, start) : text.slice(0, start) + text.slice(end + 8);
  }
}

/** Reads a commit message from a model answer, also while it is still streaming. */
export function readCommitMessage(answer: string): { summary: string; description: string } {
  let text = stripThinking(answer);
  text = text
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("```"))
    .join("\n")
    .trim();
  text = text.replace(/^(commit message|message|summary):\s*/i, "");
  const lines = text.split("\n");
  const first = lines.findIndex((l) => l.trim() !== "");
  if (first < 0) return { summary: "", description: "" };
  const summary = (lines[first] ?? "")
    .trim()
    .replace(/^["`*]+|["`*]+$/g, "")
    .trim();
  const description = lines
    .slice(first + 1)
    .join("\n")
    .trim();
  return { summary, description };
}
