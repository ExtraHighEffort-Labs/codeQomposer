import { RegistryContext } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  AuthSessionId,
  AuthStandardClientScopes,
  EnvironmentId,
  managedCapabilityDenial,
  type ManagedPolicySummary,
} from "@t3tools/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import type { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { render } from "../../../test/render";
import type { ServerClientSessionRecord } from "~/environments/primary";
import {
  AuthorizedClientsHeaderAction,
  PairingClientsList,
  RevokeOtherClientsAction,
} from "./AuthorizedClientsSettings";

const localId = EnvironmentId.make("local");
const serviceId = EnvironmentId.make("service");

const state = vi.hoisted(() => ({
  primaryEnvironmentId: null as string | null,
  policiesAtom: null as unknown,
  createPairingCredential: vi.fn(),
}));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: (() => state.primaryEnvironmentId) as never,
}));
vi.mock(import("../../state/server"), async (original) => {
  const [actual, { Atom }] = await Promise.all([original(), import("effect/reactivity")]);
  const policiesAtom = Atom.make<ReadonlyMap<string, ManagedPolicySummary>>(new Map());
  state.policiesAtom = policiesAtom;
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: Atom.family((environmentId: EnvironmentId) =>
        Atom.make((get) => {
          const managedPolicy = get(policiesAtom).get(environmentId);
          return managedPolicy === undefined ? undefined : { managedPolicy };
        }),
      ) as never,
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.createPairingCredential) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: (() => true) as never,
}));

const remoteClientsOff: ManagedPolicySummary = {
  organization: "Example Corp",
  lockedSettings: [],
  limits: { clients: ["desktop"] },
};

function setup(policies: ReadonlyArray<readonly [EnvironmentId, ManagedPolicySummary]>) {
  state.primaryEnvironmentId = localId;
  appAtomRegistry.set(
    state.policiesAtom as Atom.Writable<ReadonlyMap<string, ManagedPolicySummary>>,
    new Map(policies),
  );
}

const renderHeader = (environmentId: EnvironmentId) =>
  render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <AuthorizedClientsHeaderAction
        environmentId={environmentId}
        onPairingLinkCreated={() => {}}
        delegatableScopes={[]}
      />
    </RegistryContext.Provider>,
  );

describe("AuthorizedClientsHeaderAction", () => {
  const denial = managedCapabilityDenial(remoteClientsOff, "remoteClients")!;

  it("follows the selected service's policy, not the primary's", async () => {
    setup([[serviceId, remoteClientsOff]]);
    await using screen = await renderHeader(serviceId);

    await expect.element(screen.getByRole("group", { name: denial })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Create link" })).toBeDisabled();
  });

  it("asks for a permission before a link can be made", async () => {
    setup([]);
    await using screen = await renderHeader(serviceId);

    await userEvent.click(screen.getByRole("button", { name: "Create link" }));
    const dialog = page.getByRole("dialog", { name: "Create link" });
    await expect.element(dialog.getByText("Select at least one permission.")).toBeVisible();
    await expect.element(dialog.getByRole("button", { name: "Create link" })).toBeDisabled();
  });

  it("creates the link when Enter is pressed in the name field", async () => {
    setup([]);
    state.createPairingCredential.mockReset();
    state.createPairingCredential.mockReturnValue(new Promise(() => {}));
    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <AuthorizedClientsHeaderAction
          environmentId={localId}
          onPairingLinkCreated={() => {}}
          delegatableScopes={[...AuthStandardClientScopes]}
        />
      </RegistryContext.Provider>,
    );
    await screen.getByRole("button", { name: "Create link" }).click();
    await expect.element(page.getByPlaceholder("e.g. Living room iPad")).toHaveFocus();
    await userEvent.keyboard("iPad{Enter}");

    await vi.waitFor(() => expect(state.createPairingCredential).toHaveBeenCalledTimes(1));
    expect(state.createPairingCredential).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ label: "iPad" }) }),
    );
  });
});

function client(index: number, current = false): ServerClientSessionRecord {
  return {
    sessionId: AuthSessionId.make(`session-${index}`),
    subject: "pairing",
    scopes: [AuthOrchestrationReadScope],
    method: "browser-session-cookie",
    client: { label: current ? "This browser" : `Phone ${index}`, deviceType: "mobile" },
    issuedAt: "2026-11-01T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
    lastConnectedAt: null,
    connected: current,
    current,
  };
}

const pairingLink = {
  id: "link-1",
  scopes: [AuthOrchestrationReadScope],
  subject: "subject",
  createdAt: "2026-01-01T00:00:00.000Z",
  // Far enough out that the row never expires mid-test.
  expiresAt: "2999-01-01T00:00:00.000Z",
};

const clientList = (
  clientSessions: ReadonlyArray<ServerClientSessionRecord>,
  {
    canWrite = true,
    link,
  }: {
    canWrite?: boolean;
    link?: { endpointUrl: string | null; shareOpen: boolean };
  } = {},
) => (
  <PairingClientsList
    servedByEnvironment={link === undefined}
    endpointUrl={link?.endpointUrl ?? null}
    endpoints={[]}
    defaultEndpointKey={null}
    isLoading={false}
    pairingLinks={link ? [pairingLink] : []}
    createdPairingCredentials={new Map([[pairingLink.id, "PAIRCODE"]])}
    sharedPairingLinkId={link?.shareOpen ? pairingLink.id : null}
    clientSessions={clientSessions}
    revokingPairingLinkId={null}
    revokingClientSessionId={null}
    onRevokePairingLink={() => {}}
    onRevokeClientSession={() => {}}
    canRevoke={canWrite}
    canCreate={canWrite}
  />
);

const renderClients = (...input: Parameters<typeof clientList>) => render(clientList(...input));

describe("PairingClientsList", () => {
  it("lists the first clients and the rest when asked", async () => {
    setup([]);
    await using screen = await renderClients([
      client(0, true),
      ...Array.from({ length: 9 }, (_, index) => client(index + 1)),
    ]);

    await expect.element(screen.getByText("This device")).toBeVisible();
    expect(screen.getByRole("listitem").elements()).toHaveLength(6);
    await userEvent.click(screen.getByRole("button", { name: "Show 4 more clients" }));
    expect(screen.getByRole("listitem").elements()).toHaveLength(10);
    await expect.element(screen.getByRole("button", { name: "Revoke Phone 9" })).toBeVisible();
  });

  it("says what to do when nothing else connects", async () => {
    setup([]);
    await using screen = await renderClients([client(0, true)]);

    await expect.element(screen.getByText("Nothing else connects here yet")).toBeVisible();
    await expect.element(screen.getByText(/^Create a link/)).toBeVisible();
    expect(screen.getByRole("button", { name: /^Revoke/ }).query()).toBeNull();
  });

  it("offers no link to a connection that cannot create one", async () => {
    setup([]);
    await using screen = await renderClients([client(0, true)], { canWrite: false });

    await expect.element(screen.getByText("Nothing else connects here yet")).toBeVisible();
    expect(screen.getByText(/^Create a link/).query()).toBeNull();
  });

  it("confirms a copied pairing code on the button", async () => {
    setup([]);
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await using screen = await renderClients([], {
      link: { endpointUrl: null, shareOpen: false },
    });

    await screen.getByRole("button", { name: "Copy code" }).click();

    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(write).toHaveBeenCalledWith("PAIRCODE");
  });

  it("confirms only the button whose value was copied", async () => {
    setup([]);
    using _write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await using screen = await renderClients([], {
      link: { endpointUrl: "http://192.168.1.5:3773", shareOpen: true },
    });

    await screen.getByRole("button", { name: "Copy link" }).click();

    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Copy code only" })).toBeVisible();
  });

  it("opens the share panel once a mounted row becomes the new link and copies without the Clipboard API", async () => {
    using _write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(new DOMException("Denied", "NotAllowedError"));
    using execCommand = vi.spyOn(document, "execCommand").mockReturnValue(true);
    setup([]);
    const link = { endpointUrl: "http://192.168.1.5:3773", shareOpen: false };
    await using screen = await renderClients([], { link });
    await expect.element(screen.getByRole("button", { name: "Copy link" })).not.toBeInTheDocument();

    await screen.rerender(clientList([], { link: { ...link, shareOpen: true } }));
    await screen.getByRole("button", { name: "Copy link" }).click();

    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(execCommand).toHaveBeenCalledWith("copy");
  });
});

describe("RevokeOtherClientsAction", () => {
  const renderAction = (
    clientSessions: ReadonlyArray<ServerClientSessionRecord> | null,
    onRevoke: () => Promise<void>,
  ) =>
    render(
      <RevokeOtherClientsAction
        environmentLabel="Studio"
        clientSessions={clientSessions}
        isRevoking={false}
        offersApproval={false}
        requireApproval={async () => true}
        onRevoke={onRevoke}
      />,
    );

  it("asks before it takes access away", async () => {
    const revoke = vi.fn(async () => {});
    await using screen = await renderAction([client(0, true), client(1)], revoke);

    await userEvent.click(screen.getByRole("button", { name: "Revoke others" }));
    const dialog = page.getByRole("alertdialog", { name: "Revoke all other clients?" });
    await expect.element(dialog).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await expect.element(dialog).not.toBeInTheDocument();
    expect(revoke).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Revoke others" }));
    await userEvent.click(dialog.getByRole("button", { name: "Revoke others" }));
    await expect.element(dialog).not.toBeInTheDocument();
    expect(revoke).toHaveBeenCalledOnce();
  });

  it("is only there when another client may connect", async () => {
    const revoke = async () => {};
    await using alone = await renderAction([client(0, true)], revoke);
    expect(alone.getByRole("button", { name: "Revoke others" }).query()).toBeNull();

    await using unknown = await renderAction(null, revoke);
    await expect.element(unknown.getByRole("button", { name: "Revoke others" })).toBeVisible();
  });
});
