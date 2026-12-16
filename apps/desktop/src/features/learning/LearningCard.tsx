import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Check, Copy, GraduationCap, RotateCcw, X } from "lucide-react";
import { Button } from "@arbor/ui";
import { useUi } from "../../app/store";
import { copyText } from "../../lib/clipboard";
import { ConceptDiagram } from "./ConceptDiagram";
import { DIAGRAMS } from "./diagrams";
import { useLesson, type Lesson } from "./lessons";

/** The lesson of the last operation, in a card at the bottom left that stays until closed. */
export function LearningCard() {
  const lesson = useLesson((s) => s.lesson);
  const reduced = useReducedMotion();
  return (
    <AnimatePresence>
      {lesson && (
        <motion.section
          key="lesson"
          initial={reduced ? false : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduced ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, y: 12 }}
          transition={{ duration: 0.18 }}
          aria-live="polite"
          aria-labelledby="lesson-title"
          data-testid="lesson"
          data-concept={lesson.concept}
          className="fixed bottom-10 left-4 z-40 w-[360px] max-w-[calc(100%-2rem)] rounded-ui border border-line bg-bg-2 p-3 shadow-ui"
        >
          <LessonBody key={`${lesson.concept}:${lesson.command}`} lesson={lesson} />
        </motion.section>
      )}
    </AnimatePresence>
  );
}

function LessonBody({ lesson }: { lesson: Lesson }) {
  const { t } = useTranslation();
  const close = () => useLesson.getState().show(null);
  const learningMode = useUi((s) => s.learningMode);
  const [replay, setReplay] = useState(0);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyText(lesson.command)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  };
  const id = lesson.concept;
  return (
    <>
      <header className="flex items-start gap-2">
        <GraduationCap size={15} className="mt-0.5 shrink-0 text-accent" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-[0.846rem] text-fg-2">{t("learning.whatHappened")}</p>
          <h2 id="lesson-title" className="font-semibold">
            {t(`learning.concepts.${id}.title`)}
          </h2>
        </div>
        <button
          type="button"
          onClick={close}
          aria-label={t("learning.close")}
          className="rounded-ui p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
        >
          <X size={14} />
        </button>
      </header>
      <p className="mt-1.5 text-fg-1">{t(`learning.concepts.${id}.body`)}</p>
      <div className="relative mt-2 flex justify-center rounded-ui bg-bg-1 py-1">
        <ConceptDiagram key={replay} diagram={DIAGRAMS[id]} />
        <button
          type="button"
          onClick={() => setReplay((r) => r + 1)}
          aria-label={t("learning.replay")}
          title={t("learning.replay")}
          className="absolute top-1 right-1 rounded-ui p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
        >
          <RotateCcw size={12} />
        </button>
      </div>
      <p className="mt-2 text-[0.846rem] text-fg-2">{t("learning.command")}</p>
      <div className="mt-1 flex items-center gap-1 rounded-ui bg-bg-0 py-1 pr-1 pl-2">
        <code
          data-testid="lesson-command"
          className="min-w-0 flex-1 truncate font-mono text-[0.923rem] select-text"
          title={lesson.command}
        >
          {lesson.command}
        </code>
        <button
          type="button"
          onClick={() => void copy()}
          aria-label={copied ? t("learning.copied") : t("learning.copy")}
          title={copied ? t("learning.copied") : t("learning.copy")}
          className="rounded-ui p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
        >
          {copied ? <Check size={13} className="text-success" /> : <Copy size={13} />}
        </button>
      </div>
      {learningMode && (
        <div className="mt-2 flex justify-end">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              useUi.getState().setLearningMode(false);
              close();
            }}
          >
            {t("learning.turnOff")}
          </Button>
        </div>
      )}
    </>
  );
}
