import type { ProviderKind } from "../../ipc";

// In-house monograms: providers are told apart by a letter and a hue, never by their logos.
const BADGES: Record<ProviderKind, { letter: string; hue: number }> = {
  github: { letter: "GH", hue: 285 },
  gitlab: { letter: "GL", hue: 35 },
  bitbucket: { letter: "BB", hue: 245 },
  azureDevops: { letter: "AZ", hue: 220 },
  gitea: { letter: "GT", hue: 150 },
  jira: { letter: "JR", hue: 195 },
};

export function ProviderBadge({ kind, size = 20 }: { kind: ProviderKind; size?: number }) {
  const { letter, hue } = BADGES[kind];
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden className="shrink-0">
      <rect width="20" height="20" rx="5" fill={`oklch(0.55 0.13 ${hue})`} />
      <text
        x="10"
        y="13.4"
        textAnchor="middle"
        fontSize="8.5"
        fontWeight="700"
        fontFamily="Inter, sans-serif"
        fill="white"
      >
        {letter}
      </text>
    </svg>
  );
}
