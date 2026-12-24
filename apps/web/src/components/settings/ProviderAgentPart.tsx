import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRowHeadingLevel } from "./settingsLayout";

/** One part of a provider's page, such as Account or Models. `locked` leaves the heading readable. */
export function ProviderAgentPart({
  id,
  title,
  note,
  action,
  notice,
  locked = false,
  divided = true,
  children,
}: {
  readonly id?: string;
  readonly title: string;
  readonly note?: ReactNode;
  readonly action?: ReactNode;
  readonly notice?: ReactNode;
  readonly locked?: boolean | undefined;
  readonly divided?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <section id={id} className="mh-set-agent-part">
      <div className="mh-set-agent-part-head">
        <h3>{title}</h3>
        {action}
        {note ? <p>{note}</p> : null}
      </div>
      {notice}
      <SettingsGroup divided={divided} inert={locked} aria-disabled={locked || undefined}>
        <SettingsRowHeadingLevel value="h4">{children}</SettingsRowHeadingLevel>
      </SettingsGroup>
    </section>
  );
}

/** The part for what few people change. It starts folded on every page. */
export function ProviderAgentFoldedPart({
  title,
  locked = false,
  children,
}: {
  readonly title: string;
  readonly locked?: boolean | undefined;
  readonly children: ReactNode;
}) {
  return (
    <section className="mh-set-agent-part">
      <Collapsible>
        <div className="mh-set-agent-part-head">
          <h3>
            <CollapsibleTrigger render={<button type="button" className="mh-set-fold-title" />}>
              <ChevronRightIcon aria-hidden />
              {title}
            </CollapsibleTrigger>
          </h3>
        </div>
        <CollapsiblePanel>
          <SettingsGroup inert={locked} aria-disabled={locked || undefined}>
            <SettingsRowHeadingLevel value="h4">{children}</SettingsRowHeadingLevel>
          </SettingsGroup>
        </CollapsiblePanel>
      </Collapsible>
    </section>
  );
}
