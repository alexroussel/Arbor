import { useEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion, useReducedMotion } from "motion/react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CircleAlert,
  Compass,
  KeyRound,
  Link2,
  Moon,
  Contrast,
  Sun,
} from "lucide-react";
import { ArborLogo, Button } from "@arbor/ui";
import { APP_NAME } from "../../app/brand";
import { THEMES, useUi, type LanguagePref, type Theme } from "../../app/store";
import { useGitInfo } from "../../app/App";
import { LANGUAGE_NAMES, SUPPORTED_LANGUAGES } from "../../i18n";
import { getBackend, unwrap } from "../../ipc";
import { inputClass } from "../../components/Dialog";
import { toast } from "../../components/Toaster";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import { useSshKeyDialog } from "../signing/SshKeyDialog";
import { signingKeysKey } from "../signing/useSigning";
import { useAccounts } from "../integrations/useAccounts";
import { startTour } from "./tourSteps";

const STEPS = ["welcome", "appearance", "git", "ssh", "accounts", "finish"] as const;
type Step = (typeof STEPS)[number];

export const identityKey = ["global-identity"] as const;

/** First-run setup, shown once on a fresh install (and again from the command palette). */
export function Onboarding() {
  const onboarded = useUi((s) => s.onboarded);
  return onboarded ? null : <OnboardingScreen />;
}

function OnboardingScreen() {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  // The git step's "save the identity", run by Next before moving on.
  const saveIdentity = useRef<(() => Promise<boolean>) | null>(null);
  const reduced = useReducedMotion();
  const step: Step = STEPS[index] ?? "finish";
  const finish = () => useUi.getState().setOnboarded(true);

  const next = async () => {
    // The git step saves the identity first; a refused one keeps the user on the step.
    if (step === "git" && saveIdentity.current && !(await saveIdentity.current())) return;
    setIndex((i) => Math.min(i + 1, STEPS.length - 1));
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
      data-testid="onboarding"
      className="fixed inset-0 z-40 flex items-center justify-center overflow-y-auto bg-bg-0 p-6"
    >
      <div className="flex w-full max-w-[600px] flex-col rounded-[12px] bg-bg-2 shadow-xl">
        <div className="flex items-center gap-2 px-6 pt-5">
          <ol className="flex flex-1 gap-1.5" aria-label={t("onboarding.progress")}>
            {STEPS.map((s, i) => (
              <li
                key={s}
                aria-current={i === index ? "step" : undefined}
                className={`h-1 flex-1 rounded-full transition-colors duration-200 ${
                  i <= index ? "bg-accent" : "bg-bg-4"
                }`}
              >
                <span className="sr-only">{t(`onboarding.steps.${s}`)}</span>
              </li>
            ))}
          </ol>
          <button
            className="ml-3 text-[0.923rem] text-fg-2 hover:text-fg-0"
            onClick={finish}
            data-testid="onboarding-skip"
          >
            {t("onboarding.skip")}
          </button>
        </div>
        <motion.div
          key={step}
          initial={reduced ? false : { opacity: 0, x: 12 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.18 }}
          className="min-h-[340px] px-6 pt-5 pb-4"
        >
          {step === "welcome" && <WelcomeStep />}
          {step === "appearance" && <AppearanceStep />}
          {step === "git" && <GitStep saveRef={saveIdentity} />}
          {step === "ssh" && <SshStep />}
          {step === "accounts" && <AccountsStep />}
          {step === "finish" && <FinishStep onDone={finish} />}
        </motion.div>
        {step !== "finish" && (
          <div className="flex items-center justify-between border-t border-border px-6 py-3.5">
            <Button
              variant="ghost"
              onClick={() => setIndex((i) => Math.max(i - 1, 0))}
              disabled={index === 0}
            >
              <ArrowLeft size={14} /> {t("onboarding.back")}
            </Button>
            <Button variant="primary" onClick={() => void next()} data-testid="onboarding-next">
              {t("onboarding.next")} <ArrowRight size={14} />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function Heading({ title, body }: { title: string; body: string }) {
  return (
    <>
      <h2 id="onboarding-title" className="text-[1.385rem] font-semibold">
        {title}
      </h2>
      <p className="mt-1 mb-5 text-fg-1">{body}</p>
    </>
  );
}

function Choice({
  selected,
  onClick,
  children,
  testId,
}: {
  selected: boolean;
  onClick: () => void;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <button
      role="radio"
      aria-checked={selected}
      data-testid={testId}
      onClick={onClick}
      className={`flex items-center gap-2.5 rounded-ui border px-3.5 py-2.5 text-left transition-colors duration-150 ${
        selected ? "border-accent bg-bg-3 text-fg-0" : "border-border text-fg-1 hover:bg-bg-3"
      }`}
    >
      {children}
      {selected && <Check size={14} className="ml-auto text-accent" />}
    </button>
  );
}

function WelcomeStep() {
  const { t } = useTranslation();
  const language = useUi((s) => s.language);
  const setLanguage = useUi((s) => s.setLanguage);
  const learningMode = useUi((s) => s.learningMode);
  const setLearningMode = useUi((s) => s.setLearningMode);
  const options: LanguagePref[] = ["system", ...SUPPORTED_LANGUAGES];
  return (
    <>
      <div className="mb-4">
        <ArborLogo size={48} />
      </div>
      <Heading
        title={t("onboarding.welcome.title", { app: APP_NAME })}
        body={t("onboarding.welcome.body")}
      />
      <div className="mb-2 font-medium">{t("onboarding.welcome.language")}</div>
      <div role="radiogroup" className="grid grid-cols-3 gap-2">
        {options.map((l) => (
          <Choice
            key={l}
            selected={language === l}
            onClick={() => setLanguage(l)}
            testId={`lang-${l}`}
          >
            {l === "system" ? t("prefs.languages.system") : LANGUAGE_NAMES[l]}
          </Choice>
        ))}
      </div>
      <label className="mt-5 flex cursor-pointer items-start gap-2.5 rounded-ui bg-bg-1 p-3">
        <input
          type="checkbox"
          data-testid="learning-mode"
          checked={learningMode}
          onChange={(e) => setLearningMode(e.target.checked)}
          className="mt-0.5 accent-[var(--accent)]"
        />
        <span>
          <span className="block font-medium">{t("onboarding.welcome.learning")}</span>
          <span className="block text-fg-2">{t("onboarding.welcome.learningHint")}</span>
        </span>
      </label>
    </>
  );
}

const THEME_ICONS: Record<Theme, React.ReactNode> = {
  dark: <Moon size={15} />,
  light: <Sun size={15} />,
  "high-contrast": <Contrast size={15} />,
};

function AppearanceStep() {
  const { t } = useTranslation();
  const theme = useUi((s) => s.theme);
  const setTheme = useUi((s) => s.setTheme);
  const density = useUi((s) => s.graphDensity);
  const setDensity = useUi((s) => s.setGraphDensity);
  return (
    <>
      <Heading title={t("onboarding.appearance.title")} body={t("onboarding.appearance.body")} />
      <div className="mb-2 font-medium">{t("status.theme")}</div>
      <div role="radiogroup" className="mb-5 grid grid-cols-3 gap-2">
        {THEMES.map((th) => (
          <Choice
            key={th}
            selected={theme === th}
            onClick={() => setTheme(th)}
            testId={`theme-${th}`}
          >
            {THEME_ICONS[th]}
            {t(`status.themes.${th}`)}
          </Choice>
        ))}
      </div>
      <div className="mb-2 font-medium">{t("onboarding.appearance.density")}</div>
      <div role="radiogroup" className="grid grid-cols-2 gap-2">
        {(["comfortable", "compact"] as const).map((d) => (
          <Choice key={d} selected={density === d} onClick={() => setDensity(d)}>
            {t(`onboarding.appearance.densities.${d}`)}
          </Choice>
        ))}
      </div>
    </>
  );
}

type SaveRef = RefObject<(() => Promise<boolean>) | null>;

function GitStep({ saveRef }: { saveRef: SaveRef }) {
  const { t } = useTranslation();
  const git = useGitInfo();
  const identity = useQuery({
    queryKey: identityKey,
    queryFn: async () => unwrap(await (await getBackend()).commands.globalIdentity()),
  });
  return (
    <>
      <Heading title={t("onboarding.git.title")} body={t("onboarding.git.body")} />
      <div className="mb-5 flex items-center gap-2.5 rounded-ui bg-bg-3 px-3.5 py-2.5">
        {git.data?.supported ? (
          <>
            <Check size={15} className="shrink-0 text-success" />
            <span className="min-w-0">
              <span className="block">
                {t("onboarding.git.found", { version: git.data.version })}
              </span>
              <span className="block truncate font-mono text-[0.846rem] text-fg-2">
                {git.data.program}
              </span>
            </span>
          </>
        ) : (
          <>
            <CircleAlert size={15} className="shrink-0 text-warning" />
            <span>
              {git.data?.version
                ? t("onboarding.git.tooOld", {
                    version: git.data.version,
                    minimum: git.data.minimum,
                  })
                : t("onboarding.git.missing")}
            </span>
          </>
        )}
      </div>
      {identity.data ? (
        <IdentityForm
          initialName={identity.data.name ?? ""}
          initialEmail={identity.data.email ?? ""}
          saveRef={saveRef}
        />
      ) : (
        <div className="h-[132px]" />
      )}
    </>
  );
}

function IdentityForm({
  initialName,
  initialEmail,
  saveRef,
}: {
  initialName: string;
  initialEmail: string;
  saveRef: SaveRef;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const [name, setName] = useState(initialName);
  const [email, setEmail] = useState(initialEmail);
  const changed = name.trim() !== initialName || email.trim() !== initialEmail;
  const save = async () => {
    // Nothing typed, nothing changed: git keeps what it has (or asks at the first commit).
    if (!changed || (!name.trim() && !email.trim())) return true;
    try {
      unwrap(await (await getBackend()).commands.setGlobalIdentity(name, email));
      await qc.invalidateQueries({ queryKey: identityKey });
      toast.success(t("onboarding.git.saved"));
      return true;
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
      return false;
    }
  };
  // The parent's Next button runs the latest `save`.
  useEffect(() => {
    saveRef.current = save;
    return () => {
      saveRef.current = null;
    };
  });
  return (
    <div className="flex flex-col gap-3">
      <div className="font-medium">{t("onboarding.git.identity")}</div>
      <label className="flex flex-col gap-1">
        <span className="text-[0.923rem] text-fg-2">{t("onboarding.git.name")}</span>
        <input
          className={inputClass}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("onboarding.git.namePlaceholder")}
          autoComplete="name"
          data-testid="identity-name"
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-[0.923rem] text-fg-2">{t("onboarding.git.email")}</span>
        <input
          className={inputClass}
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          autoComplete="email"
          data-testid="identity-email"
        />
      </label>
      <p className="text-[0.923rem] text-fg-2">
        {changed ? t("onboarding.git.willSave") : t("onboarding.git.identityHint")}
      </p>
    </div>
  );
}

function SshStep() {
  const { t } = useTranslation();
  const keys = useQuery({
    queryKey: signingKeysKey,
    queryFn: async () => unwrap(await (await getBackend()).commands.signingKeys()),
  });
  const ssh = (keys.data ?? []).filter((k) => k.format === "ssh");
  return (
    <>
      <Heading title={t("onboarding.ssh.title")} body={t("onboarding.ssh.body")} />
      {keys.isPending ? (
        <div className="h-10" />
      ) : ssh.length > 0 ? (
        <ul className="mb-4 flex flex-col gap-1.5" data-testid="ssh-keys">
          {ssh.slice(0, 4).map((k) => (
            <li key={k.id} className="flex items-center gap-2.5 rounded-ui bg-bg-3 px-3.5 py-2">
              <KeyRound size={14} className="shrink-0 text-success" />
              <span className="min-w-0 truncate font-mono text-[0.846rem]">{k.id}</span>
              {k.label && <span className="ml-auto truncate text-fg-2">{k.label}</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-4 rounded-ui bg-bg-3 px-3.5 py-2.5 text-fg-1">
          {t("onboarding.ssh.none")}
        </p>
      )}
      <Button onClick={() => useSshKeyDialog.getState().show()} data-testid="onboarding-ssh-new">
        <KeyRound size={14} /> {t("onboarding.ssh.create")}
      </Button>
      <p className="mt-3 text-[0.923rem] text-fg-2">{t("onboarding.ssh.optional")}</p>
    </>
  );
}

function AccountsStep() {
  const { t } = useTranslation();
  const { accounts } = useAccounts();
  return (
    <>
      <Heading title={t("onboarding.accounts.title")} body={t("onboarding.accounts.body")} />
      {accounts.length > 0 && (
        <p className="mb-4 flex items-center gap-2 rounded-ui bg-bg-3 px-3.5 py-2.5">
          <Check size={15} className="text-success" />
          {t("onboarding.accounts.connected", { count: accounts.length })}
        </p>
      )}
      <Button onClick={() => useUi.getState().openPrefs("integrations")}>
        <Link2 size={14} /> {t("onboarding.accounts.connect")}
      </Button>
      <p className="mt-3 text-[0.923rem] text-fg-2">{t("onboarding.accounts.optional")}</p>
    </>
  );
}

function FinishStep({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const [busy, setBusy] = useState(false);
  const tour = async () => {
    setBusy(true);
    try {
      const repo = unwrap(await (await getBackend()).commands.openDemoRepository());
      onDone();
      useUi.getState().openRepoInTab(repo);
      startTour();
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col items-center pt-6 text-center">
      <Compass size={40} className="mb-4 text-accent" />
      <h2 id="onboarding-title" className="text-[1.385rem] font-semibold">
        {t("onboarding.finish.title")}
      </h2>
      <p className="mt-1 mb-7 max-w-[44ch] text-fg-1">{t("onboarding.finish.body")}</p>
      <div className="flex flex-col gap-2.5">
        <Button
          variant="primary"
          size="lg"
          onClick={() => void tour()}
          disabled={busy}
          aria-busy={busy}
          data-testid="onboarding-tour"
        >
          <Compass size={15} />{" "}
          {busy ? t("onboarding.finish.preparing") : t("onboarding.finish.tour")}
        </Button>
        <Button variant="ghost" onClick={onDone} data-testid="onboarding-done">
          {t("onboarding.finish.start", { app: APP_NAME })}
        </Button>
      </div>
      <p className="mt-6 text-[0.923rem] text-fg-2">{t("onboarding.finish.later")}</p>
    </div>
  );
}
