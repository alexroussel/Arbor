import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { Button, Kbd } from "@arbor/ui";
import { useShortcut } from "../../app/useShortcut";
import { TOUR_STEPS, placeCard, useTour, type Rect } from "./tourSteps";

const CARD_W = 340;
const PAD = 6;
// The lit element's accent ring, then the dimmed rest of the window.
const DIM = "0 0 0 2px var(--color-accent), 0 0 0 9999px rgb(0 0 0 / 0.55)";

/** The guided tour: the current stop's element stays lit, the rest of the window dims. */
export function Tour() {
  const step = useTour((s) => s.step);
  return step === null ? null : <TourStop key={step} index={step} />;
}

function sameRect(a: Rect | null, b: Rect | null) {
  return a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);
}

function TourStop({ index }: { index: number }) {
  const { t } = useTranslation();
  const go = useTour((s) => s.go);
  const step = TOUR_STEPS[index];
  const palette = useShortcut("palette.open");
  const [target, setTarget] = useState<Rect | null>(null);
  const [view, setView] = useState({ w: window.innerWidth, h: window.innerHeight });
  const [cardH, setCardH] = useState(190);
  const card = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);

  // Follow the element while panels open, resize or load.
  useEffect(() => {
    const measure = () => {
      const el = step?.target ? document.querySelector(`[data-tour="${step.target}"]`) : null;
      const r = el?.getBoundingClientRect();
      const rect =
        r && r.width > 0 && r.height > 0 ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
      setTarget((prev) => (sameRect(prev, rect ?? null) ? prev : (rect ?? null)));
      setView((v) =>
        v.w === window.innerWidth && v.h === window.innerHeight
          ? v
          : { w: window.innerWidth, h: window.innerHeight },
      );
      const h = card.current?.offsetHeight;
      if (h) setCardH((prev) => (prev === h ? prev : h));
    };
    const frame = requestAnimationFrame(measure);
    const timer = window.setInterval(measure, 250);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(frame);
      window.clearInterval(timer);
      window.removeEventListener("resize", measure);
    };
  }, [step]);

  useEffect(() => {
    next.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") go(null);
      else if (e.key === "ArrowRight") go(index + 1);
      else if (e.key === "ArrowLeft" && index > 0) go(index - 1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [go, index]);

  if (!step) return null;
  const last = index === TOUR_STEPS.length - 1;
  const lit = target && {
    x: target.x - PAD,
    y: target.y - PAD,
    w: target.w + PAD * 2,
    h: target.h + PAD * 2,
  };
  const pos = placeCard(lit, { w: CARD_W, h: cardH }, view);

  return (
    <div className="fixed inset-0 z-50" data-testid="tour" data-step={step.id}>
      {/* Clicks outside the card do nothing: the tour ends with its own buttons or Esc. */}
      <div className="absolute inset-0" aria-hidden />
      <div
        aria-hidden
        className="pointer-events-none absolute rounded-ui motion-safe:transition-all motion-safe:duration-200"
        style={
          lit
            ? {
                left: lit.x,
                top: lit.y,
                width: lit.w,
                height: lit.h,
                boxShadow: DIM,
              }
            : {
                left: view.w / 2,
                top: view.h / 2,
                width: 0,
                height: 0,
                boxShadow: DIM,
              }
        }
      />
      <div
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        className="absolute rounded-[10px] bg-bg-2 p-4 shadow-xl ring-1 ring-border motion-safe:transition-[left,top] motion-safe:duration-200"
        style={{ left: pos.x, top: pos.y, width: CARD_W }}
      >
        <div className="mb-1 flex items-center">
          <span className="text-[0.846rem] text-fg-2">
            {t("tour.progress", { step: index + 1, total: TOUR_STEPS.length })}
          </span>
          <button
            className="ml-auto rounded p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
            onClick={() => go(null)}
            aria-label={t("tour.end")}
          >
            <X size={14} />
          </button>
        </div>
        <h2 id="tour-title" className="font-semibold">
          {t(`tour.steps.${step.id}.title`)}
        </h2>
        <p id="tour-body" className="mt-1 text-fg-1">
          {t(`tour.steps.${step.id}.body`)}
        </p>
        {step.id === "palette" && palette && (
          <p className="mt-2.5">
            <Kbd>{palette}</Kbd>
          </p>
        )}
        <div className="mt-4 flex items-center gap-2">
          {index > 0 && (
            <Button size="sm" variant="ghost" onClick={() => go(index - 1)}>
              <ArrowLeft size={13} /> {t("onboarding.back")}
            </Button>
          )}
          <Button
            ref={next}
            size="sm"
            variant="primary"
            className="ml-auto"
            onClick={() => go(last ? null : index + 1)}
            data-testid="tour-next"
          >
            {last ? t("tour.done") : t("onboarding.next")}
            {!last && <ArrowRight size={13} />}
          </Button>
        </div>
      </div>
    </div>
  );
}
