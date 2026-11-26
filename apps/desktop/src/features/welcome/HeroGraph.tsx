import { laneColor } from "@arbor/ui";
import { useUi } from "../../app/store";

const MAIN = 36;
const FEAT = 76;
const FIX = 116;

/** Horizontal Bézier connector between two lanes (fork or merge). */
const link = (x1: number, y1: number, x2: number, y2: number) => {
  const mx = (x1 + x2) / 2;
  return `M${x1} ${y1}C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`;
};

/**
 * Decorative commit graph drawn in the welcome header: a main lane, a feature branch
 * that forks and merges back, and a fix branch still in progress. Fades out to the left.
 */
export function HeroGraph({ className = "" }: { className?: string }) {
  const theme = useUi((s) => s.theme) === "light" ? "light" : "dark";
  const [main, feat, fix] = [laneColor(0, theme), laneColor(2, theme), laneColor(1, theme)];
  const commits: [number, number, string, number][] = [
    [40, MAIN, main, 7],
    [110, MAIN, main, 7],
    [210, FEAT, feat, 7],
    [270, FEAT, feat, 7],
    [190, MAIN, main, 7],
    [330, MAIN, main, 5],
    [300, FIX, fix, 7],
    [370, FIX, fix, 7],
    [420, MAIN, main, 7],
    [440, FIX, fix, 7],
  ];
  return (
    <svg viewBox="0 0 520 152" className={className} aria-hidden>
      <defs>
        <linearGradient id="hero-fade" x1="0" x2="1">
          <stop offset="0" stopColor="var(--bg-2)" stopOpacity="1" />
          <stop offset="0.5" stopColor="var(--bg-2)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <g fill="none" strokeWidth="3" strokeLinecap="round">
        <path d={`M0 ${MAIN}H480`} stroke={main} />
        <path d={link(110, MAIN, 170, FEAT)} stroke={feat} />
        <path d={`M170 ${FEAT}H290`} stroke={feat} />
        <path d={link(290, FEAT, 330, MAIN)} stroke={feat} />
        <path d={link(190, MAIN, 260, FIX)} stroke={fix} />
        <path d={`M260 ${FIX}H440`} stroke={fix} />
      </g>
      <circle
        cx="490"
        cy={MAIN}
        r="7"
        fill="var(--bg-2)"
        stroke={main}
        strokeWidth="2.5"
        strokeDasharray="3 3"
      />
      <g stroke="var(--bg-2)" strokeWidth="3">
        {commits.map(([x, y, c, r], i) => (
          <circle key={i} cx={x} cy={y} r={r} fill={c} />
        ))}
      </g>
      <rect width="520" height="152" fill="url(#hero-fade)" />
    </svg>
  );
}
