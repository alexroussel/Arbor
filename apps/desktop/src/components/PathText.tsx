import { Fragment } from "react";

/**
 * A file path that wraps after its separators, so a long path breaks into readable folder
 * names instead of at dashes or mid-name (a name longer than a line still breaks anywhere).
 */
export function PathText({ path, className = "" }: { path: string; className?: string }) {
  const parts = path.split(/(?<=[\\/])/);
  return (
    <span className={`font-mono [overflow-wrap:anywhere] ${className}`}>
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && <wbr />}
          {part.split("-").join("‑")}
        </Fragment>
      ))}
    </span>
  );
}
