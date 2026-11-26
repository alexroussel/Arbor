/**
 * Original Arbor mark: a stylized tree whose trunk and boughs are drawn as a Git graph
 * (first-parent trunk, two forked branches, commit nodes as leaves).
 */
export function ArborLogo({ size = 32, title = "Arbor" }: { size?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role="img" aria-label={title}>
      <title>{title}</title>
      <g fill="none" strokeLinecap="round" strokeWidth="4.5">
        <path d="M32 60V12" stroke="#3fb4ff" />
        <path d="M32 46c0-9-14-9-14-18v-6" stroke="#2ee6a6" />
        <path d="M32 40c0-8 14-8 14-16v-4" stroke="#ff9f1c" />
      </g>
      <g strokeWidth="3.5" stroke="var(--bg-0, #0b0f17)">
        <circle cx="32" cy="12" r="6" fill="#3fb4ff" />
        <circle cx="18" cy="20" r="5.5" fill="#2ee6a6" />
        <circle cx="46" cy="18" r="5.5" fill="#ff9f1c" />
        <circle cx="32" cy="30" r="4.5" fill="#3fb4ff" />
      </g>
    </svg>
  );
}
