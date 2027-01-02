import {
  type DesktopUpdateReleaseNote,
  type DesktopUpdateState,
  type EnvironmentId,
  managedUpdatesDenial,
  type ServerConfig,
} from "@t3tools/contracts";
import { displayedVersion } from "@t3tools/shared/releaseResource";
import { parseSemver } from "@t3tools/shared/semver";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Atom, type AtomRegistry } from "effect/reactivity";
import { type M, mSource, msg } from "gt-i18n";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import { sameData } from "./sameData.ts";
import type { ServerUpdateState } from "./server.ts";

/** The desktop app this client runs in. Every other host is the environment it serves. */
export const THIS_APP = "this-app";
export type HostUpdateHost = typeof THIS_APP | EnvironmentId;

export type HostUpdatePhase = "available" | "downloading" | "downloaded" | "installing" | "manual";
export type HostUpdateStep = "download" | "install";

export interface HostUpdateNote {
  readonly title: string | null;
  readonly text: string;
}

export interface HostUpdateRelease {
  readonly version: string;
  readonly intro: string | null;
  readonly notes: ReadonlyArray<HostUpdateNote>;
  /** Changes the host left out of `notes`. */
  readonly omitted: number;
}

interface DesktopOffer {
  readonly version: string;
  readonly currentVersion: string;
  readonly phase: HostUpdatePhase;
  /** Whole percent, or null while the host has not reported one. */
  readonly percent: number | null;
  /** `message` is null when the host only knows that the update did not apply. */
  readonly problem: { readonly step: HostUpdateStep; readonly message: string | null } | null;
  readonly rollbackUnavailable: boolean;
  readonly releases: ReadonlyArray<HostUpdateRelease>;
}

/** One desktop app with a newer release, wherever it runs. */
export interface HostUpdateOffer extends DesktopOffer {
  readonly host: HostUpdateHost;
  /** Null for this app, which updates over desktop IPC instead of its server. */
  readonly environmentId: EnvironmentId | null;
  /** Null for this app. */
  readonly machine: string | null;
  readonly onWindows: boolean;
  readonly canInstall: boolean;
  readonly snoozed: boolean;
}

/** What this client asked a host to do. It outlives the connection the host's restart drops. */
type HostUpdateRequest = { readonly offer: HostUpdateOffer; readonly step: HostUpdateStep } & (
  | { readonly status: "pending" }
  | { readonly status: "failed"; readonly message: string }
);

/** How a request ended. "stopped" means the host never acted, which needs no explanation. */
export type HostUpdateOutcome =
  | { readonly status: "done" | "stopped" }
  | { readonly status: "failed"; readonly message: string };

/** The version each host's prompts are hidden for. A different version shows them again. */
type HostUpdateSnoozes = Readonly<Record<string, string>>;

export interface HostUpdateSnoozeStorage {
  readonly read: () => string | null;
  readonly write: (value: string) => void;
  /** Reports writes by this client's other windows. */
  readonly subscribe?: (changed: () => void) => () => void;
}

const MAX_RELEASES = 6;
const MAX_NOTES = 24;
const MAX_NOTE_LENGTH = 600;
const MAX_INTRO_LENGTH = 2_000;
const MAX_VERSION_LENGTH = 64;
const MAX_MACHINE_LENGTH = 64;
const SUMMARY_TITLES = 3;

/**
 * Notes can come from another machine. Control and direction characters could hide or reorder the
 * text around them, so they never reach the screen, and markup stays literal.
 */
function plainText(text: string, limit: number): string {
  const clean = text
    .slice(0, limit * 2)
    .replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length <= limit
    ? clean
    : `${clean
        .slice(0, limit - 1)
        .replace(/\p{Surrogate}$/u, "")
        .trimEnd()}…`;
}

// Signed feeds write "Title: detail" and generated summaries "**Title** detail". A commit prefix
// such as "fix(web):" is not a title.
const NOTE_TITLE =
  /^(?:\*\*(?<bold>[^*]{1,80})\*\* |(?![a-z]+(?:\([^)]*\))?!?:)(?<plain>[^:]{1,80}): )(?<text>.+)$/;

function releaseNote(item: string): HostUpdateNote {
  const clean = plainText(item, MAX_NOTE_LENGTH);
  const match = NOTE_TITLE.exec(clean)?.groups;
  return match
    ? { title: (match["bold"] ?? match["plain"])!.trim(), text: match["text"]! }
    : { title: null, text: clean };
}

function release(note: DesktopUpdateReleaseNote): HostUpdateRelease {
  const intro = note.intro === undefined ? "" : plainText(note.intro, MAX_INTRO_LENGTH);
  const notes = note.items
    .slice(0, MAX_NOTES)
    .map(releaseNote)
    .filter(({ text }) => text !== "");
  return {
    version: plainText(note.version, MAX_VERSION_LENGTH),
    intro: intro === "" ? null : intro,
    notes,
    // A generated summary also counts its intro lines, so its total says nothing about `notes`.
    omitted: intro === "" ? Math.max(0, Math.floor(note.totalItems) - notes.length) : 0,
  };
}

function offerPhase(state: DesktopUpdateState): HostUpdatePhase | null {
  switch (state.status) {
    case "available":
    case "downloading":
    case "manual":
      return state.status;
    case "downloaded":
      // The download can settle before the host names the version it kept.
      return state.downloadedVersion === null ? "downloading" : "downloaded";
    case "checking":
      // Hourly checks keep the offer, so a prompt does not blink while one runs.
      if (state.downloadedVersion !== null) return "downloaded";
      return state.enabled ? "available" : "manual";
    case "error":
      if (state.errorContext === "download") return "available";
      return state.errorContext !== "check" && state.downloadedVersion !== null
        ? "downloaded"
        : null;
    default:
      return null;
  }
}

/** What a desktop app's update state offers, or null when there is nothing to tell anyone. */
export function desktopUpdateOffer(state: DesktopUpdateState | null): DesktopOffer | null {
  const phase = state === null ? null : offerPhase(state);
  if (state === null || phase === null) return null;
  const version = phase === "downloaded" ? state.downloadedVersion : state.availableVersion;
  if (
    version === null ||
    version === state.currentVersion ||
    version.length > MAX_VERSION_LENGTH ||
    parseSemver(version) === null
  ) {
    return null;
  }
  const step =
    phase === "downloaded" && state.errorContext === "install"
      ? "install"
      : phase === "available" && state.errorContext === "download"
        ? "download"
        : null;
  const notApplied =
    state.notAppliedVersion === version && (phase === "available" || phase === "downloaded");
  return {
    version,
    currentVersion: state.currentVersion,
    phase,
    percent:
      phase === "downloading" && state.downloadPercent !== null
        ? Math.min(100, Math.max(0, Math.floor(state.downloadPercent)))
        : null,
    problem:
      step !== null
        ? { step, message: state.message?.trim() || null }
        : notApplied
          ? { step: "install", message: null }
          : null,
    rollbackUnavailable: state.rollbackUnavailable === true,
    releases: state.releaseNotes.slice(0, MAX_RELEASES).map(release),
  };
}

/** Overlays what this client asked for, which the host's own state may not show yet. */
function withRequest(offer: HostUpdateOffer, request: HostUpdateRequest | undefined) {
  if (request === undefined || request.offer.version !== offer.version) return offer;
  if (request.status === "pending") {
    if (request.step === "install") {
      return { ...offer, phase: "installing" as const, percent: null, problem: null };
    }
    return offer.phase === "available"
      ? { ...offer, phase: "downloading" as const, percent: null, problem: null }
      : offer;
  }
  const waitsFor = request.step === "download" ? "available" : "downloaded";
  return offer.phase === waitsFor && offer.problem === null
    ? { ...offer, problem: { step: request.step, message: request.message } }
    : offer;
}

// Work in progress comes first, so its progress never hides behind another host's offer.
const PHASE_ORDER: Record<HostUpdatePhase, number> = {
  installing: 0,
  downloading: 1,
  downloaded: 2,
  available: 2,
  manual: 2,
};

const SnoozesJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const decodeSnoozes = Schema.decodeUnknownOption(SnoozesJson);
const encodeSnoozes = Schema.encodeSync(SnoozesJson);
const NO_SNOOZES: HostUpdateSnoozes = {};

function readSnoozes(storage: HostUpdateSnoozeStorage): HostUpdateSnoozes {
  return Option.getOrElse(decodeSnoozes(storage.read()), () => NO_SNOOZES);
}

/**
 * The updates of every desktop app this client can see: its own over IPC, and each connected
 * environment's through its server. One offer is prompted at a time.
 */
export function createHostUpdateAtoms(options: {
  /** Null outside the desktop app. */
  readonly thisAppAtom: Atom.Atom<DesktopUpdateState | null>;
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly serverConfigValueAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<Pick<ServerConfig, "environment" | "managedPolicy"> | null>;
  /** Null while the host is offline. */
  readonly desktopUpdateStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<DesktopUpdateState | null>;
  readonly serverUpdateStateAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerUpdateState>;
  readonly permissionAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
  /** Servers this app runs update with it, so their reports repeat its own offer. */
  readonly updatesWithThisApp: (entry: ConnectionCatalogEntry) => boolean;
  readonly storage: HostUpdateSnoozeStorage;
}) {
  const snoozesAtom = Atom.writable(
    (get) => {
      const unsubscribe = options.storage.subscribe?.(() =>
        get.setSelf(readSnoozes(options.storage)),
      );
      if (unsubscribe !== undefined) get.addFinalizer(unsubscribe);
      return readSnoozes(options.storage);
    },
    (context, snoozes: HostUpdateSnoozes) => {
      context.setSelf(snoozes);
      options.storage.write(encodeSnoozes(snoozes));
    },
  ).pipe(Atom.keepAlive, Atom.withLabel("host-update:snoozes"));

  const requestsAtom = Atom.make<Readonly<Record<string, HostUpdateRequest>>>({}).pipe(
    // A restart outlives the screen that asked for it.
    Atom.keepAlive,
    Atom.withLabel("host-update:requests"),
  );

  const isManaged = (get: Atom.AtomContext, environmentId: EnvironmentId) => {
    const policy = get(options.serverConfigValueAtom(environmentId))?.managedPolicy;
    return policy !== undefined && managedUpdatesDenial(policy) !== undefined;
  };

  const isWindows = (get: Atom.AtomContext, environmentId: EnvironmentId) =>
    get(options.serverConfigValueAtom(environmentId))?.environment.platform.os === "windows";

  const offersAtom = Atom.make((get): ReadonlyArray<HostUpdateOffer> => {
    const snoozes = get(snoozesAtom);
    const requests = get(requestsAtom);
    const offers: HostUpdateOffer[] = [];
    const add = (offer: HostUpdateOffer) => offers.push(withRequest(offer, requests[offer.host]));

    const entries = [...get(options.catalogValueAtom).entries];
    const thisApp = desktopUpdateOffer(get(options.thisAppAtom));
    if (
      thisApp !== null &&
      !entries.some(([id, entry]) => options.updatesWithThisApp(entry) && isManaged(get, id))
    ) {
      add({
        ...thisApp,
        host: THIS_APP,
        environmentId: null,
        machine: null,
        onWindows: entries.some(
          ([id, entry]) => options.updatesWithThisApp(entry) && isWindows(get, id),
        ),
        canInstall: true,
        snoozed: snoozes[THIS_APP] === thisApp.version,
      });
    }

    for (const [environmentId, entry] of entries) {
      if (options.updatesWithThisApp(entry)) continue;
      const request = requests[environmentId];
      const offer = desktopUpdateOffer(get(options.desktopUpdateStateAtom(environmentId)));
      if (offer === null) {
        // The host is away while it restarts, and reports no offer until its updater runs again.
        if (request?.status === "pending" && request.step === "install") {
          add({ ...request.offer, snoozed: snoozes[environmentId] === request.offer.version });
        }
        continue;
      }
      if (isManaged(get, environmentId)) continue;
      const capabilities = get(options.serverConfigValueAtom(environmentId))?.environment
        .capabilities;
      // Another screen, such as Connections, can have started this host's update.
      const updating = get(options.serverUpdateStateAtom(environmentId)).status === "running";
      add({
        ...offer,
        ...(updating
          ? {
              phase:
                offer.phase === "downloaded" ? ("installing" as const) : ("downloading" as const),
              problem: null,
            }
          : {}),
        host: environmentId,
        environmentId,
        machine: plainText(entry.target.label, MAX_MACHINE_LENGTH),
        onWindows: isWindows(get, environmentId),
        canInstall:
          capabilities?.serverSelfUpdate === "desktop-managed" &&
          capabilities.desktopAppUpdate === true &&
          get(options.permissionAtom(environmentId)),
        snoozed: snoozes[environmentId] === offer.version,
      });
    }
    return offers.sort((left, right) => PHASE_ORDER[left.phase] - PHASE_ORDER[right.phase]);
  }).pipe(
    // Every config push rebuilds the list; equal offers must not redraw the prompts.
    Atom.withEquality(sameData),
    Atom.withLabel("host-update:offers"),
  );

  /** The one offer to prompt with. Null when there is none, or Later hid them all. */
  const noticeAtom = Atom.make(
    (get) => get(offersAtom).find((offer) => !offer.snoozed) ?? null,
  ).pipe(Atom.withLabel("host-update:notice"));

  /** What About and the command palette open. Later does not hide it, which is the way back. */
  const reviewableAtom = Atom.make((get) => get(noticeAtom) ?? get(offersAtom)[0] ?? null).pipe(
    Atom.withLabel("host-update:reviewable"),
  );

  const reviewingAtom = Atom.make<{ readonly host: HostUpdateHost } | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel("host-update:reviewing"),
  );
  const reviewStateAtom = Atom.make((get) => {
    const reviewing = get(reviewingAtom);
    const offer = get(offersAtom).find((candidate) => candidate.host === reviewing?.host) ?? null;
    const previous = Option.getOrNull(
      get.self<{ readonly reviewing: typeof reviewing; readonly ended: boolean }>(),
    );
    // An offer that went away closes its review. The same host's next one must not reopen it.
    const ended = offer === null || (previous?.reviewing === reviewing && previous?.ended === true);
    return { reviewing, ended, offer: ended ? null : offer };
  });
  /** The offer whose review is open. */
  const reviewAtom = Atom.make((get) => get(reviewStateAtom).offer).pipe(
    Atom.withLabel("host-update:review"),
  );

  const setSnoozed = (
    registry: AtomRegistry.AtomRegistry,
    offer: HostUpdateOffer,
    snoozed: boolean,
  ) => {
    const { [offer.host]: _previous, ...others } = registry.get(snoozesAtom);
    registry.set(snoozesAtom, snoozed ? { ...others, [offer.host]: offer.version } : others);
  };

  const setRequest = (
    registry: AtomRegistry.AtomRegistry,
    host: HostUpdateHost,
    request: HostUpdateRequest | null,
  ) => {
    const { [host]: _previous, ...others } = registry.get(requestsAtom);
    registry.set(requestsAtom, request === null ? others : { ...others, [host]: request });
  };

  return {
    offersAtom,
    noticeAtom,
    reviewableAtom,
    reviewAtom,
    openReview: (registry: AtomRegistry.AtomRegistry, offer: HostUpdateOffer) =>
      registry.set(reviewingAtom, { host: offer.host }),
    closeReview: (registry: AtomRegistry.AtomRegistry) => registry.set(reviewingAtom, null),
    setSnoozed,
    /**
     * Marks the offer busy while `perform` runs, and keeps its failure on the offer. Acting on an
     * update ends its snooze, so progress and the restart prompt are not hidden. Does nothing while
     * the host is already busy. Resolves to whether the host did it.
     */
    request: async (
      registry: AtomRegistry.AtomRegistry,
      offer: HostUpdateOffer,
      step: HostUpdateStep,
      perform: () => Promise<HostUpdateOutcome>,
    ): Promise<boolean> => {
      if (registry.get(requestsAtom)[offer.host]?.status === "pending") return false;
      setSnoozed(registry, offer, false);
      setRequest(registry, offer.host, { offer, step, status: "pending" });
      const outcome = await perform();
      setRequest(
        registry,
        offer.host,
        outcome.status === "failed" ? { offer, step, ...outcome } : null,
      );
      return outcome.status === "done";
    },
  };
}

/** The titles of the offered release's first notes, for a one-line summary. */
export function hostUpdateHighlights(offer: HostUpdateOffer): ReadonlyArray<string> {
  const offered = offer.releases.find(({ version }) => version === offer.version);
  return (offered?.notes ?? [])
    .flatMap(({ title }) => (title === null ? [] : [title]))
    .slice(0, SUMMARY_TITLES);
}

/** For a pill beside other controls. */
export function hostUpdateShortLabel(offer: HostUpdateOffer, resolve: M = mSource): string {
  const version = displayedVersion(offer.version);
  if (offer.problem !== null) return resolve(msg("Update failed"));
  switch (offer.phase) {
    case "available":
    case "manual":
      return resolve(msg`Update ${{ version }}`);
    case "downloading":
      return offer.percent === null
        ? resolve(msg("Downloading…"))
        : resolve(msg`Downloading ${{ percent: offer.percent }}%`);
    case "downloaded":
      return resolve(msg`${{ version }} ready`);
    case "installing":
      return resolve(msg("Installing…"));
  }
}

export function hostUpdateTitle(offer: HostUpdateOffer, resolve: M = mSource): string {
  const version = displayedVersion(offer.version);
  const { machine } = offer;
  if (offer.problem !== null) {
    if (offer.problem.step === "download") {
      return machine === null
        ? resolve(msg`Update ${{ version }} did not download`)
        : resolve(msg`Update ${{ version }} did not download on ${{ machine }}`);
    }
    return machine === null
      ? resolve(msg`Update ${{ version }} did not install`)
      : resolve(msg`Update ${{ version }} did not install on ${{ machine }}`);
  }
  switch (offer.phase) {
    case "available":
    case "manual":
      return machine === null
        ? resolve(msg`codeQomposer ${{ version }} is available`)
        : resolve(msg`codeQomposer ${{ version }} is available on ${{ machine }}`);
    case "downloading":
      return machine === null
        ? resolve(msg`Downloading ${{ version }}…`)
        : resolve(msg`Downloading ${{ version }} on ${{ machine }}…`);
    case "downloaded":
      return machine === null
        ? resolve(msg`${{ version }} is ready to install`)
        : resolve(msg`${{ version }} is ready to install on ${{ machine }}`);
    case "installing":
      return machine === null
        ? resolve(msg`Installing ${{ version }}…`)
        : resolve(msg`Installing ${{ version }} on ${{ machine }}…`);
  }
}

/** Why this client cannot act on the offer, or null when it can. */
export function hostUpdateViewOnlyText(offer: HostUpdateOffer, resolve: M = mSource) {
  return offer.canInstall || offer.machine === null
    ? null
    : resolve(
        msg`You can’t install it from here. Someone who manages ${{ machine: offer.machine }} can.`,
      );
}
