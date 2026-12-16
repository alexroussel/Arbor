import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Copy, ExternalLink, Globe, KeyRound, LogOut } from "lucide-react";
import { Button } from "@arbor/ui";
import { Field, inputClass } from "../../components/Dialog";
import { confirmDialog } from "../../components/Prompt";
import { toast } from "../../components/Toaster";
import { getBackend, unwrap, type Account, type DeviceStart, type ProviderInfo } from "../../ipc";
import { copyText } from "../../lib/clipboard";
import { openExternal } from "../../lib/openUrl";
import { initialsOf } from "../profiles/useProfiles";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import { AddSshKeyPanel } from "./AddSshKeyPanel";
import { ProviderBadge } from "./ProviderBadge";
import { PROVIDER_NAMES, useAccounts } from "./useAccounts";

/** Preferences > Integrations: connected accounts, and connecting a new one. */
export function IntegrationsEditor() {
  const { t } = useTranslation();
  const { accounts, loading, providers, added, signOut } = useAccounts();
  const [connecting, setConnecting] = useState<ProviderInfo | null>(null);
  const [addingKey, setAddingKey] = useState<Account | null>(null);

  if (addingKey) return <AddSshKeyPanel account={addingKey} onBack={() => setAddingKey(null)} />;

  if (connecting)
    return (
      <ConnectPanel
        provider={connecting}
        onBack={() => setConnecting(null)}
        onDone={(a) => {
          added(a);
          setConnecting(null);
        }}
      />
    );

  return (
    <div className="pt-1">
      <h3 className="mb-2 text-[0.923rem] font-medium text-fg-1">{t("integrations.accounts")}</h3>
      {loading ? (
        <div className="h-12 animate-pulse rounded-ui bg-bg-1" />
      ) : accounts.length === 0 ? (
        <p className="mb-4 text-fg-2">{t("integrations.none")}</p>
      ) : (
        <ul className="mb-5 space-y-1" aria-label={t("integrations.accounts")}>
          {accounts.map((a) => (
            <AccountRow
              key={a.id}
              account={a}
              defaultHost={providers.find((p) => p.kind === a.kind)?.defaultHost ?? null}
              onAddKey={
                a.kind === "azureDevops" || a.kind === "jira" ? undefined : () => setAddingKey(a)
              }
              onSignOut={async () => {
                const ok = await confirmDialog({
                  title: t("integrations.disconnectTitle", { login: a.login }),
                  body: t("integrations.disconnectBody", { provider: PROVIDER_NAMES[a.kind] }),
                  confirm: t("integrations.disconnect"),
                  danger: true,
                });
                if (ok) await signOut(a);
              }}
            />
          ))}
        </ul>
      )}
      <h3 className="mb-2 text-[0.923rem] font-medium text-fg-1">{t("integrations.connect")}</h3>
      <div className="grid grid-cols-2 gap-2">
        {providers.map((p) => (
          <button
            key={p.kind}
            onClick={() => setConnecting(p)}
            className="flex h-11 items-center gap-2.5 rounded-ui bg-bg-1 px-3 text-left ring-1 ring-line hover:bg-bg-3 focus-visible:ring-accent"
          >
            <ProviderBadge kind={p.kind} />
            <span className="min-w-0 flex-1 truncate text-fg-0">{PROVIDER_NAMES[p.kind]}</span>
            {p.selfHosted && p.hostsCode && (
              <span className="text-[0.769rem] text-fg-3">{t("integrations.selfHosted")}</span>
            )}
          </button>
        ))}
      </div>
      <p className="mt-4 text-[0.885rem] text-fg-3">{t("integrations.privacy")}</p>
    </div>
  );
}

function AccountRow({
  account: a,
  defaultHost,
  onAddKey,
  onSignOut,
}: {
  account: Account;
  defaultHost: string | null;
  onAddKey?: () => void;
  onSignOut: () => void;
}) {
  const { t } = useTranslation();
  const [broken, setBroken] = useState(false);
  return (
    <li className="flex h-12 items-center gap-3 rounded-ui bg-bg-1 px-3">
      {a.avatarUrl && !broken ? (
        <img
          src={a.avatarUrl}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
          className="h-7 w-7 shrink-0 rounded-full bg-bg-4"
        />
      ) : (
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-bg-4 text-[0.769rem] font-semibold">
          {initialsOf(a.name ?? a.login)}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate text-fg-0">
          {a.name ?? a.login}
          {a.name && <span className="ml-1.5 text-fg-2">{a.login}</span>}
        </div>
        <div className="flex items-center gap-1.5 truncate text-[0.846rem] text-fg-2">
          <ProviderBadge kind={a.kind} size={12} />
          {PROVIDER_NAMES[a.kind]}
          {a.host !== defaultHost && <span className="truncate">· {a.host}</span>}
        </div>
      </div>
      {onAddKey && (
        <Button variant="ghost" onClick={onAddKey}>
          <KeyRound size={13} /> {t("integrations.addKeyShort")}
        </Button>
      )}
      <Button variant="ghost" onClick={onSignOut} aria-label={t("integrations.disconnect")}>
        <LogOut size={13} /> {t("integrations.disconnect")}
      </Button>
    </li>
  );
}

type Method = "browser" | "token";

function ConnectPanel({
  provider: p,
  onBack,
  onDone,
}: {
  provider: ProviderInfo;
  onBack: () => void;
  onDone: (a: Account) => void;
}) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const [host, setHost] = useState("");
  const [method, setMethod] = useState<Method>(p.deviceFlow ? "browser" : "token");
  const [clientId, setClientId] = useState("");
  const [login, setLogin] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [flow, setFlow] = useState<(DeviceStart & { copied: boolean }) | null>(null);
  const hostArg = host.trim() || null;
  const customHost = hostArg !== null && hostArg.replace(/\/+$/, "") !== p.defaultHost;
  const needsClientId = !p.builtinClientId || customHost;
  const needsHost = p.defaultHost === null && !hostArg;

  const commands = async () => (await getBackend()).commands;

  const startBrowser = async () => {
    setBusy(true);
    try {
      const f = unwrap(
        await (await commands()).hostingDeviceStart(p.kind, hostArg, clientId.trim() || null),
      );
      setFlow({ ...f, copied: await copyText(f.userCode) });
      await openExternal(f.verificationUri).catch(() => undefined);
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
    } finally {
      setBusy(false);
    }
  };

  const signInWithToken = async () => {
    setBusy(true);
    try {
      onDone(
        unwrap(
          await (
            await commands()
          ).hostingSignInToken(p.kind, hostArg, login.trim() || null, token.trim()),
        ),
      );
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
    } finally {
      setBusy(false);
    }
  };

  const openTokenPage = async () => {
    try {
      await openExternal(unwrap(await (await commands()).hostingTokenUrl(p.kind, hostArg)));
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
    }
  };

  return (
    <div className="max-w-lg pt-1">
      <button
        onClick={() => {
          if (flow) void commands().then((c) => c.hostingDeviceCancel(flow.flowId));
          onBack();
        }}
        className="mb-3 flex items-center gap-1.5 rounded-ui text-fg-2 hover:text-fg-0"
      >
        <ArrowLeft size={13} /> {t("integrations.back")}
      </button>
      <h3 className="mb-4 flex items-center gap-2.5 text-[1rem] font-semibold">
        <ProviderBadge kind={p.kind} size={22} />
        {t("integrations.connectTo", { provider: PROVIDER_NAMES[p.kind] })}
      </h3>

      {flow ? (
        <DeviceWait
          flow={flow}
          onDone={onDone}
          onRestart={() => setFlow(null)}
          onFail={(message) => {
            toast.error(message);
            setFlow(null);
          }}
        />
      ) : (
        <>
          {p.selfHosted && (
            <Field
              label={t(p.hostsCode ? "integrations.server" : "integrations.jiraSite")}
              hint={p.defaultHost ? t("integrations.serverHint") : undefined}
            >
              <input
                className={inputClass}
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder={
                  p.defaultHost ??
                  (p.hostsCode ? "https://git.example.com" : "https://your-team.atlassian.net")
                }
                spellCheck={false}
              />
            </Field>
          )}
          {p.deviceFlow && (
            <div role="tablist" className="mb-3.5 flex gap-1 rounded-ui bg-bg-1 p-0.5">
              {(["browser", "token"] as const).map((m) => (
                <button
                  key={m}
                  role="tab"
                  aria-selected={method === m}
                  onClick={() => setMethod(m)}
                  className={`flex h-7 flex-1 items-center justify-center gap-1.5 rounded-[5px] ${
                    method === m ? "bg-bg-3 text-fg-0" : "text-fg-2 hover:text-fg-0"
                  }`}
                >
                  {m === "browser" ? <Globe size={13} /> : <KeyRound size={13} />}
                  {t(`integrations.method.${m}`)}
                </button>
              ))}
            </div>
          )}
          {method === "browser" ? (
            <>
              <p className="mb-3 text-fg-2">{t("integrations.browserHint")}</p>
              {needsClientId && (
                <Field label={t("integrations.clientId")} hint={t("integrations.clientIdHint")}>
                  <input
                    className={inputClass}
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value)}
                    spellCheck={false}
                  />
                </Field>
              )}
              <Button
                variant="primary"
                disabled={busy || needsHost || (needsClientId && !clientId.trim())}
                onClick={() => void startBrowser()}
              >
                <Globe size={13} /> {t("integrations.signInBrowser")}
              </Button>
            </>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void signInWithToken();
              }}
            >
              {p.tokenNeedsLogin && (
                <Field
                  label={t(p.hostsCode ? "integrations.login" : "integrations.email")}
                  hint={p.hostsCode ? t("integrations.loginHint") : undefined}
                >
                  <input
                    className={inputClass}
                    value={login}
                    onChange={(e) => setLogin(e.target.value)}
                    autoComplete="username"
                    spellCheck={false}
                  />
                </Field>
              )}
              <Field
                label={t(p.hostsCode ? "integrations.token" : "integrations.apiToken")}
                hint={
                  <button
                    type="button"
                    onClick={() => void openTokenPage()}
                    disabled={needsHost}
                    className="inline-flex items-center gap-1 text-accent hover:underline disabled:opacity-50"
                  >
                    {t("integrations.createToken")} <ExternalLink size={11} />
                  </button>
                }
              >
                <input
                  type="password"
                  className={inputClass}
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
              <Button
                type="submit"
                variant="primary"
                disabled={
                  busy || needsHost || !token.trim() || (p.tokenNeedsLogin && !login.trim())
                }
              >
                <KeyRound size={13} /> {t("integrations.signInToken")}
              </Button>
            </form>
          )}
        </>
      )}
    </div>
  );
}

/** Shows the code to type in the browser and polls until the user approves. */
function DeviceWait({
  flow,
  onDone,
  onRestart,
  onFail,
}: {
  flow: DeviceStart & { copied: boolean };
  onDone: (a: Account) => void;
  onRestart: () => void;
  onFail: (message: string) => void;
}) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const callbacks = useRef({ onDone, onFail, errorMessage });
  useEffect(() => {
    callbacks.current = { onDone, onFail, errorMessage };
  });
  const [ended, setEnded] = useState<"expired" | "denied" | null>(null);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let interval = flow.interval * 1000;
    const deadline = Date.now() + flow.expiresIn * 1000;
    const poll = async () => {
      if (stopped) return;
      if (Date.now() > deadline) return setEnded("expired");
      try {
        const status = unwrap(await (await getBackend()).commands.hostingDevicePoll(flow.flowId));
        if (stopped) return;
        switch (status.status) {
          case "done":
            return callbacks.current.onDone(status.account);
          case "expired":
          case "denied":
            return setEnded(status.status);
          case "slowDown":
            interval += 5000;
        }
        timer = setTimeout(() => void poll(), interval);
      } catch (e) {
        if (!stopped) callbacks.current.onFail(callbacks.current.errorMessage(e));
      }
    };
    timer = setTimeout(() => void poll(), interval);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [flow]);

  if (ended)
    return (
      <div>
        <p className="mb-3 text-fg-1">{t(`integrations.${ended}`)}</p>
        <Button variant="primary" onClick={onRestart}>
          {t("integrations.tryAgain")}
        </Button>
      </div>
    );

  return (
    <div>
      <p className="mb-3 text-fg-2">
        {t(flow.copied ? "integrations.enterCopiedCode" : "integrations.enterCode")}
      </p>
      <div className="mb-3 flex items-center gap-3">
        <code
          data-testid="device-code"
          className="rounded-ui bg-bg-1 px-4 py-2 font-mono text-[1.538rem] tracking-[0.15em] text-fg-0 select-all"
        >
          {flow.userCode}
        </code>
        <Button
          variant="secondary"
          onClick={() =>
            void copyText(flow.userCode).then((ok) =>
              ok ? toast.success(t("commit.copied")) : toast.error(t("commit.copyFailed")),
            )
          }
        >
          <Copy size={13} /> {t("integrations.copyCode")}
        </Button>
      </div>
      <Button
        variant="secondary"
        onClick={() => void openExternal(flow.verificationUri).catch(() => undefined)}
      >
        <ExternalLink size={13} /> {t("integrations.openPage")}
      </Button>
      <p className="mt-4 flex items-center gap-2 text-fg-2">
        <span className="h-2 w-2 animate-pulse rounded-full bg-accent motion-reduce:animate-none" />
        {t("integrations.waiting")}
      </p>
    </div>
  );
}
