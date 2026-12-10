import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@arbor/ui";
import { Field, inputClass } from "../../components/Dialog";
import { confirmDialog } from "../../components/Prompt";
import type { Profile } from "../../ipc";
import { useSigning } from "../signing/useSigning";
import { initialsOf, useProfiles } from "./useProfiles";

const blank: Profile = { id: 0, name: "", gitName: "", gitEmail: "", signingKey: null };

/** Preferences > Profiles: the list on the left, the selected profile's form on the right. */
export function ProfilesEditor() {
  const { t } = useTranslation();
  const { profiles, active, save, remove } = useProfiles();
  const [selected, setSelected] = useState<number | "new" | null>(null);
  const current =
    selected === "new" ? blank : (profiles.find((p) => p.id === selected) ?? profiles[0] ?? null);
  return (
    <div className="flex gap-4 pt-1">
      <div className="w-48 shrink-0">
        <ul className="mb-2 space-y-0.5" role="listbox" aria-label={t("profiles.title")}>
          {profiles.map((p) => (
            <li key={p.id}>
              <button
                role="option"
                aria-selected={current?.id === p.id && selected !== "new"}
                onClick={() => setSelected(p.id)}
                className={`flex h-9 w-full items-center gap-2 rounded-ui px-2 text-left ${
                  current?.id === p.id && selected !== "new"
                    ? "bg-accent-soft text-fg-0"
                    : "text-fg-1 hover:bg-bg-3"
                }`}
              >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-bg-4 text-[0.769rem] font-semibold">
                  {initialsOf(p.name)}
                </span>
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                {active?.id === p.id && (
                  <span className="text-[0.769rem] text-accent">{t("profiles.active")}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
        <Button variant="secondary" onClick={() => setSelected("new")}>
          <Plus size={13} /> {t("profiles.add")}
        </Button>
      </div>
      <div className="min-w-0 flex-1">
        {current ? (
          <ProfileForm
            key={selected === "new" ? "new" : current.id}
            profile={current}
            onSave={async (p) => {
              if (await save(p)) setSelected(p.id === 0 ? null : p.id);
            }}
            onDelete={
              current.id === 0
                ? undefined
                : async () => {
                    const ok = await confirmDialog({
                      title: t("profiles.deleteTitle", { name: current.name }),
                      body: t("profiles.deleteBody"),
                      confirm: t("profiles.delete"),
                      danger: true,
                    });
                    if (ok && (await remove(current.id))) setSelected(null);
                  }
            }
          />
        ) : (
          <p className="pt-2 text-fg-2">{t("profiles.empty")}</p>
        )}
      </div>
    </div>
  );
}

function ProfileForm({
  profile,
  onSave,
  onDelete,
}: {
  profile: Profile;
  onSave: (p: Profile) => Promise<void>;
  onDelete?: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const { keys } = useSigning();
  const [draft, setDraft] = useState(profile);
  const set = (patch: Partial<Profile>) => setDraft((d) => ({ ...d, ...patch }));
  const valid =
    draft.name.trim() !== "" && draft.gitName.trim() !== "" && /\S@\S/.test(draft.gitEmail);
  const keyOptions = [...keys];
  if (draft.signingKey && !keyOptions.some((k) => k.id === draft.signingKey))
    keyOptions.unshift({ format: "openpgp", id: draft.signingKey, label: draft.signingKey });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) void onSave(draft);
      }}
    >
      <Field label={t("profiles.name")}>
        <input
          className={inputClass}
          value={draft.name}
          placeholder={t("profiles.namePlaceholder")}
          onChange={(e) => set({ name: e.target.value })}
        />
      </Field>
      <Field label={t("profiles.gitName")}>
        <input
          className={inputClass}
          value={draft.gitName}
          onChange={(e) => set({ gitName: e.target.value })}
        />
      </Field>
      <Field label={t("profiles.gitEmail")}>
        <input
          className={inputClass}
          type="email"
          value={draft.gitEmail}
          onChange={(e) => set({ gitEmail: e.target.value })}
        />
      </Field>
      <Field label={t("profiles.signingKey")} hint={t("profiles.signingKeyHint")}>
        <select
          className={inputClass}
          value={draft.signingKey ?? ""}
          onChange={(e) => set({ signingKey: e.target.value || null })}
        >
          <option value="">{t("signing.defaultKey")}</option>
          {keyOptions.map((k) => (
            <option key={k.id} value={k.id}>
              {t(`signing.formats.${k.format}`)} · {k.label}
            </option>
          ))}
        </select>
      </Field>
      <p className="mb-3 text-[0.923rem] text-fg-2">{t("profiles.explain")}</p>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={!valid}>
          {profile.id === 0 ? t("profiles.create") : t("profiles.save")}
        </Button>
        {onDelete && (
          <Button variant="ghost" onClick={() => void onDelete()}>
            <Trash2 size={13} /> {t("profiles.delete")}
          </Button>
        )}
      </div>
    </form>
  );
}
