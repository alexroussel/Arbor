import type { CSSProperties } from "react";

export function Skeleton({ className = "", style }: { className?: string; style?: CSSProperties }) {
  return (
    <div
      aria-hidden
      className={`rounded-ui ${className}`}
      style={{
        background:
          "linear-gradient(90deg, var(--bg-2) 0px, var(--bg-3) 120px, var(--bg-2) 240px) no-repeat",
        backgroundColor: "var(--bg-2)",
        backgroundSize: "200px 100%",
        animation: "arbor-shimmer 1.4s ease-in-out infinite",
        ...style,
      }}
    />
  );
}
