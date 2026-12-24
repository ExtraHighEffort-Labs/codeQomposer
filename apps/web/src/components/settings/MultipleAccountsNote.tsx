import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProviderDriverKind } from "@t3tools/contracts";
import { T, Var } from "gt-react";

import { providersIgnoringCheckedAtAtom } from "../../state/server";

const MULTIPLE_ACCOUNTS_FAQ_URL =
  "https://github.com/ExtraHighEffort-Labs/codeQomposer/blob/prod/docs/user/faq.md#can-i-add-a-bunch-of-accounts-for-one-provider";

const PROVIDER_NAMES = new Map<string, string>([
  ["codex", "Codex"],
  ["claudeAgent", "Claude"],
]);

/** Shown while adding a Claude or Codex account when the environment already has one signed in. */
export function MultipleAccountsNote({
  environmentId,
  driver,
}: {
  readonly environmentId: EnvironmentId;
  readonly driver: ProviderDriverKind;
}) {
  const providerName = PROVIDER_NAMES.get(driver);
  const hasSignedInAccount = useAtomValue(
    providersIgnoringCheckedAtAtom(environmentId),
    (providers) =>
      providerName !== undefined &&
      providers.some(
        (provider) => provider.driver === driver && provider.auth.status === "authenticated",
      ),
  );
  if (!hasSignedInAccount) return null;
  return (
    <div role="note" className="mh-set-notice">
      <p>
        <T>
          We do not recommend managing multiple <Var>{providerName}</Var> accounts in codeQomposer.{" "}
          <a
            href={MULTIPLE_ACCOUNTS_FAQ_URL}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2"
          >
            More info
          </a>
        </T>
      </p>
    </div>
  );
}
