import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  createHostUpdateAtoms,
  type HostUpdateOffer,
  type HostUpdateOutcome,
} from "@t3tools/client-runtime/state/host-update";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { DesktopBridge } from "@t3tools/contracts";
import { displayedVersion } from "@t3tools/shared/releaseResource";
import { AsyncResult, Atom } from "effect/reactivity";
import { type M, msg, useGT, useMessages } from "gt-react";

import { environmentCatalog } from "../../connection/catalog";
import { ensureLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { desktopUpdateStateAtom } from "../../state/desktopUpdate";
import type { useEnvironments } from "../../state/environments";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { readRestartedChats } from "../sidebar/restartedChats";
import {
  collectRestartingMachines,
  restartedChatsWarning,
} from "../sidebar/updateEverything.logic";
import { isHostedByThisApp, type ReportLocalUpdateError } from "../sidebar/useUpdateEverything";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { confirmLocalRestart, downloadLocalUpdate, installLocalUpdate } from "./localUpdate";

const SNOOZES_KEY = "t3code:host-update-snoozes";

export const hostUpdates = createHostUpdateAtoms({
  thisAppAtom: Atom.make((get) => AsyncResult.getOrElse(get(desktopUpdateStateAtom), () => null)),
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  desktopUpdateStateAtom: serverEnvironment.desktopUpdateStateAtom,
  serverUpdateStateAtom: serverEnvironment.updateStateAtom,
  permissionAtom: serverEnvironment.installHostUpdateCommand.permissionAtom,
  updatesWithThisApp: (entry) => isHostedByThisApp({ entry }),
  // A full or blocked store still hides the prompt until the page reloads.
  storage: {
    read: () => {
      try {
        return window.localStorage.getItem(SNOOZES_KEY);
      } catch {
        return null;
      }
    },
    write: (value) => {
      try {
        window.localStorage.setItem(SNOOZES_KEY, value);
      } catch {}
    },
    subscribe: (changed) => {
      const onStorage = (event: StorageEvent) => {
        if (event.key === SNOOZES_KEY || event.key === null) changed();
      };
      window.addEventListener("storage", onStorage);
      return () => window.removeEventListener("storage", onStorage);
    },
  },
});

type Environment = Pick<
  ReturnType<typeof useEnvironments>["environments"][number],
  "environmentId" | "entry" | "connection" | "serverConfig"
>;

/** The servers that stop when this offer installs. */
export function restartingHosts(offer: HostUpdateOffer, environments: ReadonlyArray<Environment>) {
  return collectRestartingMachines(
    environments.map((environment) => ({
      environmentId: environment.environmentId,
      serverConfig: environment.serverConfig,
      connected: environment.connection.phase === "connected",
      hostedByThisApp: isHostedByThisApp(environment),
    })),
    offer.environmentId === null ? [] : [{ environmentId: offer.environmentId }],
    offer.environmentId === null,
  );
}

/** Asks before any restart, and counts the chats it stops at the moment of asking. */
function confirmRestart(offer: HostUpdateOffer, m: M): Promise<boolean> {
  const chats = readRestartedChats(
    restartingHosts(
      offer,
      Array.from(
        appAtomRegistry.get(environmentPresentations.presentationsAtom),
        ([environmentId, environment]) => ({ ...environment, environmentId }),
      ),
    ),
  );
  if (offer.machine === null) {
    return confirmLocalRestart(
      {
        availableVersion: offer.version,
        downloadedVersion: offer.version,
        currentVersion: offer.currentVersion,
        ...(offer.rollbackUnavailable ? { rollbackUnavailable: true } : {}),
      },
      chats,
    );
  }
  const { machine } = offer;
  const working = restartedChatsWarning(chats, m);
  const message = [
    m(
      msg`Install ${{ version: displayedVersion(offer.version) }} and restart codeQomposer on ${{ machine }}?`,
    ),
    working ?? m(msg("It closes and reopens on that computer, then reconnects here on its own.")),
    offer.rollbackUnavailable
      ? m(
          msg`${{ version: displayedVersion(offer.currentVersion) }} won’t be kept on ${{ machine }}, so you can’t roll back from Settings there.`,
        )
      : null,
  ]
    .filter((part) => part !== null)
    .join("\n\n");
  return ensureLocalApi().dialogs.confirm(
    message,
    working === null
      ? { initialFocus: "confirm" }
      : { cancelLabel: m(msg("Wait")), confirmLabel: m(msg("Restart now")) },
  );
}

/** What the prompts do with an offer. Failures stay on the offer instead of adding a toast. */
export function useHostUpdateActions() {
  const gt = useGT();
  const m = useMessages();
  const downloadHost = useAtomCommand(serverEnvironment.downloadHostUpdateCommand, {
    reportFailure: false,
  });
  const installHost = useAtomCommand(serverEnvironment.installHostUpdateCommand, {
    reportFailure: false,
  });

  const settled = (result: AtomCommandResult<unknown, unknown>): HostUpdateOutcome =>
    result._tag === "Success"
      ? { status: "done" }
      : isAtomCommandInterrupted(result)
        ? { status: "stopped" }
        : {
            status: "failed",
            message:
              thrownErrorMessage(squashAtomCommandFailure(result), m) ??
              gt`An unexpected error occurred.`,
          };
  const runLocal = async (
    call: (bridge: DesktopBridge, reportError: ReportLocalUpdateError) => Promise<unknown>,
  ): Promise<HostUpdateOutcome> => {
    if (!window.desktopBridge) return { status: "stopped" };
    const failures: string[] = [];
    const done = await call(window.desktopBridge, (_title, description) => {
      failures.push(description);
    });
    return failures[0] === undefined
      ? { status: done ? "done" : "stopped" }
      : { status: "failed", message: failures[0] };
  };

  return {
    download: async (offer: HostUpdateOffer) => {
      hostUpdates.closeReview(appAtomRegistry);
      const { environmentId, version } = offer;
      await hostUpdates.request(appAtomRegistry, offer, "download", () =>
        environmentId === null
          ? runLocal(downloadLocalUpdate)
          : downloadHost({ environmentId, targetVersion: version }).then(settled),
      );
    },
    install: async (offer: HostUpdateOffer) => {
      hostUpdates.closeReview(appAtomRegistry);
      if (!(await confirmRestart(offer, m))) return;
      const { environmentId, version, machine } = offer;
      const installed = await hostUpdates.request(appAtomRegistry, offer, "install", () =>
        environmentId === null
          ? runLocal((bridge, reportError) => installLocalUpdate(bridge, version, reportError))
          : installHost({ environmentId, targetVersion: version }).then(settled),
      );
      if (installed && machine !== null) {
        toastManager.add({
          type: "success",
          title: gt`${{ machine }} updated`,
          description: gt`Desktop app relaunched on ${{ version: displayedVersion(version) }}.`,
        });
      }
    },
    /** Hides the prompts for this version on this host. */
    later: (offer: HostUpdateOffer) => {
      hostUpdates.setSnoozed(appAtomRegistry, offer, true);
      hostUpdates.closeReview(appAtomRegistry);
      const toastId = toastManager.add(
        stackedThreadToast({
          type: "info",
          title: gt`Update ${{ version: displayedVersion(offer.version) }} hidden`,
          description: gt`Review it any time in Settings → About. The next version shows up by itself.`,
          actionProps: {
            children: gt`Undo`,
            onClick: () => {
              toastManager.close(toastId);
              hostUpdates.setSnoozed(appAtomRegistry, offer, false);
            },
          },
        }),
      );
    },
    showAgain: (offer: HostUpdateOffer) => {
      hostUpdates.setSnoozed(appAtomRegistry, offer, false);
    },
    review: (offer: HostUpdateOffer) => hostUpdates.openReview(appAtomRegistry, offer),
  };
}
