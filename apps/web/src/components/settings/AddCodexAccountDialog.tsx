import { containsSignInAddress } from "@t3tools/client-runtime/state/provider-instance-display";
import { AuthProvidersManageScope } from "@t3tools/contracts";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { isAtomCommandOutcomeUnknown } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type EnvironmentId,
  type ServerProvider,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useRef, useState, type ReactNode } from "react";
import { usesChatGptSharing } from "@t3tools/shared/usageLimits";

import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { useEnvironmentPresentation } from "../../state/presentation";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { WizardFooter, WizardPanel, WizardPopup } from "../ui/wizard";
import { chatGptAccountStep } from "./AddProviderInstanceDialog.logic";
import { AddProviderWizardHeader, SignInStage } from "./AddProviderWizard";
import { accountNamed } from "./CodexSetupSection.logic";
import { MultipleAccountsNote } from "./MultipleAccountsNote";

const CODEX_DRIVER_KIND = ProviderDriverKind.make("codex");

/** The ID of a ChatGPT account create the server never answered, and its setter. */
export type UnansweredAccount = readonly [
  ProviderInstanceId | null,
  (instanceId: ProviderInstanceId) => void,
];

export function AddCodexAccountDialog({
  environmentId,
  onClose,
  onBack,
  unanswered,
  renderSetup,
  onAccountCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
  /** Returns to the step that opened this one, before an account exists. */
  readonly onBack?: (() => void) | undefined;
  /** Keeps an unanswered create with an opener that can leave this step and come back. */
  readonly unanswered?: UnansweredAccount | undefined;
  // Told when the account is created; the dialog then runs its own sign-in.
  readonly onAccountCreated?:
    | ((instanceId: ProviderInstanceId, displayName: string) => void)
    | undefined;
  readonly renderSetup: (instanceId: ProviderInstanceId, provider: ServerProvider) => ReactNode;
}) {
  const gt = useGT();
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const settings = useEnvironmentSettings(environmentId);
  const environmentLabel =
    useEnvironmentPresentation(environmentId).presentation?.entry.target.label;
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const [name, setName] = useState(
    () => gt({ context: "default name for a ChatGPT account" })`Personal`,
  );
  const displayName = `ChatGPT - ${name.trim()}`;
  // Holds the saved name: the field may have been edited since an unanswered create.
  const [account, setAccount] = useState<{
    readonly instanceId: ProviderInstanceId;
    readonly displayName: string;
  } | null>(null);
  const instanceId = account?.instanceId ?? null;
  const shownName = account?.displayName ?? displayName;
  const [pending, setPending] = useState(false);
  // Two quick submits land before the pending render; each would add an account.
  const creating = useRef(false);
  const [nameProblem, setNameProblem] = useState<string | null>(null);
  const [createFailed, setCreateFailed] = useState(false);
  // The ID of a create the server never answered, so trying again cannot make a second account.
  const ownUnanswered = useState<ProviderInstanceId | null>(null);
  const [unansweredId, setUnansweredId] = unanswered ?? ownUnanswered;
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  // Closes itself once the new account connects; the owner unmounts it after
  // the close animation.
  const connected = usesChatGptSharing(provider);

  const problemWith = (value: string) => {
    if (!value.trim()) return gt`Enter a name for this account.`;
    const taken = accountNamed(
      providers.filter((candidate) => candidate.instanceId !== unansweredId),
      `ChatGPT - ${value.trim()}`,
    );
    return taken
      ? gt`${{ account: taken.displayName ?? taken.instanceId }} already exists. Use a name you can tell apart.`
      : null;
  };

  const finishCreate = (id: ProviderInstanceId, savedName: string) => {
    onAccountCreated?.(id, savedName);
    setAccount({ instanceId: id, displayName: savedName });
  };

  const createAccount = async () => {
    if (creating.current || !readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    const step = chatGptAccountStep(
      settings.providerInstances,
      unansweredId,
      ProviderInstanceId.make(`codex_${randomUUID()}`),
      displayName,
    );
    if ("saved" in step) {
      finishCreate(step.saved.instanceId, step.saved.displayName);
      return;
    }
    const problem = problemWith(name);
    setNameProblem(problem);
    if (problem) return;
    creating.current = true;
    setPending(true);
    setCreateFailed(false);
    const result = await persistProviderInstance(step.create);
    if (result._tag === "Success") {
      finishCreate(step.create.instanceId, displayName);
    } else {
      if (isAtomCommandOutcomeUnknown(result)) setUnansweredId(step.create.instanceId);
      setCreateFailed(true);
    }
    creating.current = false;
    setPending(false);
  };

  return (
    <Dialog
      open={!connected}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onOpenChangeComplete={(open) => {
        if (!open && connected) onClose();
      }}
    >
      <WizardPopup size="wide" height="fixed">
        <AddProviderWizardHeader
          title={gt`Add ChatGPT account`}
          name={account?.displayName ?? "Codex"}
          icon={
            <ProviderInstanceIcon
              driverKind={CODEX_DRIVER_KIND}
              displayName={shownName}
              iconClassName="size-5"
            />
          }
          environmentLabel={environmentLabel ?? ""}
          steps={[gt({ context: "wizard step" })`Account`, gt`Sign in`]}
          currentStep={instanceId ? 1 : 0}
        />
        <WizardPanel>
          {instanceId ? (
            provider?.setup ? (
              <div className="s2-b02">
                <div className="s2-b02-card">{renderSetup(instanceId, provider)}</div>
              </div>
            ) : (
              <div className="s2-b02">
                <SignInStage tone="busy" title={gt`Preparing sign-in.`} />
              </div>
            )
          ) : (
            <form
              id="add-codex-account"
              className="grid gap-3"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void createAccount();
              }}
            >
              <p className="mh-set-row-note">
                {gt`Each account signs in on its own. Choose the account to add on the sign-in page.`}
              </p>
              <div className="mh-set-agent-field">
                <label htmlFor="add-codex-account-name">
                  <T>Account name</T>
                </label>
                <Input
                  id="add-codex-account-name"
                  autoFocus
                  value={name}
                  disabled={pending}
                  aria-describedby="add-codex-account-name-help"
                  aria-invalid={nameProblem !== null || undefined}
                  onChange={(event) => {
                    setName(event.target.value);
                    setNameProblem(null);
                  }}
                  onBlur={() => setNameProblem(problemWith(name))}
                  placeholder={gt`e.g. Personal or Work`}
                />
                <p
                  id="add-codex-account-name-help"
                  role={nameProblem ? "alert" : undefined}
                  className={nameProblem ? "mh-set-agent-problem" : "mh-set-row-note"}
                >
                  {nameProblem ??
                    (containsSignInAddress(name)
                      ? gt`The model picker hides email addresses. Use a nickname, such as Work or Personal.`
                      : gt`Shown in the provider list and in the model picker.`)}
                </p>
              </div>
              {environmentLabel ? (
                <p className="mh-set-row-note">
                  {gt`Adds the account on ${{ environment: environmentLabel }}. It signs in on its own, apart from any Codex CLI login there and from your codeQomposer sign-in.`}
                </p>
              ) : null}
              {createFailed ? (
                <p role="alert" className="mh-set-agent-problem">
                  {unansweredId
                    ? gt`Could not confirm that the account was added. Try again checks for it first.`
                    : gt`Could not add the account. Nothing was saved.`}
                </p>
              ) : null}
              <MultipleAccountsNote environmentId={environmentId} driver={CODEX_DRIVER_KIND} />
            </form>
          )}
        </WizardPanel>
        <WizardFooter
          leading={
            instanceId ? (
              <Button size="sm" variant="ghost-muted" onClick={onClose}>
                <T>Skip for now</T>
              </Button>
            ) : (
              <Button
                size="sm"
                variant="ghost-muted"
                disabled={pending}
                onClick={onBack ?? onClose}
              >
                {onBack ? gt`Back` : gt`Cancel`}
              </Button>
            )
          }
        >
          {instanceId ? null : (
            <Button
              type="submit"
              form="add-codex-account"
              size="sm"
              variant="you"
              disabled={pending || !name.trim() || !canManageProviders}
            >
              {pending ? <Spinner aria-hidden /> : null}
              {pending ? gt`Adding account…` : createFailed ? gt`Try again` : gt`Continue`}
            </Button>
          )}
        </WizardFooter>
      </WizardPopup>
    </Dialog>
  );
}
