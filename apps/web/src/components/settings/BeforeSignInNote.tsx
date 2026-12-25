import { useMessages } from "gt-react";

import type { ProviderSetupGuide } from "../../onboarding/providerSetupGuide";
import { InlineButton } from "../ui/button";

/** What to know before signing in to a provider, such as what its plan covers. */
export function BeforeSignInNote({ guide }: { readonly guide: ProviderSetupGuide }) {
  const m = useMessages();
  if (guide.beforeSignIn === null) return null;
  return (
    <p className="mt-1 text-xs text-muted-foreground">
      {m(guide.beforeSignIn.text)}{" "}
      <InlineButton
        render={<a href={guide.beforeSignIn.href} target="_blank" rel="noreferrer noopener" />}
      >
        {m(guide.beforeSignIn.link)}
      </InlineButton>
    </p>
  );
}
