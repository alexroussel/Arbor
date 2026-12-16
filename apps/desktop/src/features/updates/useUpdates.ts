import { create } from "zustand";
import i18n from "../../i18n";
import { getBackend, unwrap, type AvailableUpdate } from "../../ipc";
import { toast } from "../../components/Toaster";

/**
 * Update checks (ADR-047). Nothing reaches the network unless the user asks ("Check for
 * updates") or turned on the check at startup.
 */
interface UpdatesState {
  /** Whether this build can update itself (a release build given the update key). */
  supported: boolean | null;
  checking: boolean;
  installing: boolean;
  /** The newer version offered to the user, while the dialog is open. */
  offer: AvailableUpdate | null;
  dismiss: () => void;
}

export const useUpdates = create<UpdatesState>((set) => ({
  supported: null,
  checking: false,
  installing: false,
  offer: null,
  dismiss: () => set({ offer: null }),
}));

/** Whether this build can update itself; asked once. */
export async function updatesSupported(): Promise<boolean> {
  const known = useUpdates.getState().supported;
  if (known !== null) return known;
  const supported = await (await getBackend()).commands.updatesAvailable();
  useUpdates.setState({ supported });
  return supported;
}

/**
 * Asks for a newer version. `quiet` (the check at startup) says nothing when there is
 * none or when the server cannot be reached.
 */
export async function checkForUpdates(quiet = false) {
  const t = i18n.t.bind(i18n);
  if (!(await updatesSupported())) {
    if (!quiet) toast.error(t("updates.unsupported"));
    return;
  }
  if (useUpdates.getState().checking) return;
  useUpdates.setState({ checking: true });
  try {
    const info = unwrap(await (await getBackend()).commands.checkForUpdate());
    if (info.available) useUpdates.setState({ offer: info.available });
    else if (!quiet) toast.success(t("updates.upToDate", { version: info.current }));
  } catch {
    if (!quiet) toast.error(t("updates.checkFailed"));
  } finally {
    useUpdates.setState({ checking: false });
  }
}

/** Downloads, verifies and installs the offered version, then restarts the app. */
export async function installUpdate() {
  useUpdates.setState({ installing: true });
  try {
    unwrap(await (await getBackend()).commands.installUpdate(`update-${Date.now()}`));
  } catch {
    toast.error(i18n.t("updates.installFailed"));
  } finally {
    useUpdates.setState({ installing: false, offer: null });
  }
}
