import { SettingsGroup } from "./SettingsGroup";
import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { useSettingsSearchTarget, useSettingsSearchTargetId } from "./settingsLayout";

export function FoldedSettingsSection({
  id,
  title,
  targetIds,
  summary,
  control,
  headerPlacement = "inside",
  collapsedContent,
  children,
}: {
  readonly id: string;
  readonly title: ReactNode;
  readonly targetIds?: readonly string[];
  readonly summary?: string | null;
  readonly control?: ReactNode;
  readonly headerPlacement?: "inside" | "outside";
  /** Shown under the header only while folded. */
  readonly collapsedContent?: ReactNode;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const searchTargetId = useSettingsSearchTargetId();
  const targetRef = useSettingsSearchTarget<HTMLElement>(id);
  // A search jump lands inside the fold, so open it before the scroll runs.
  const [seenSearchTargetId, setSeenSearchTargetId] = useState<string | null>(null);
  if (seenSearchTargetId !== searchTargetId) {
    setSeenSearchTargetId(searchTargetId);
    const inside =
      searchTargetId !== null && (searchTargetId === id || targetIds?.includes(searchTargetId));
    if (inside && !open) setOpen(true);
  }

  if (headerPlacement === "outside") {
    return (
      <section id={id} ref={targetRef} tabIndex={-1} className="mh-set-section">
        <Collapsible open={open} onOpenChange={setOpen}>
          <div data-settings-scroll-target className="mh-set-section-head">
            <h2>
              <CollapsibleTrigger render={<button type="button" className="mh-set-fold-title" />}>
                <ChevronRightIcon aria-hidden />
                {title}
              </CollapsibleTrigger>
            </h2>
            {control}
          </div>
          <CollapsiblePanel>
            <SettingsGroup>{children}</SettingsGroup>
          </CollapsiblePanel>
        </Collapsible>
      </section>
    );
  }

  return (
    <section id={id} ref={targetRef} tabIndex={-1} className="outline-none">
      <Collapsible open={open} onOpenChange={setOpen} render={<SettingsGroup divided={false} />}>
        {/* On a narrow screen the controls drop below the title instead of covering it. */}
        <div className="flex flex-wrap items-center gap-x-4">
          <CollapsibleTrigger
            render={<button type="button" className="mh-set-fold min-w-0 flex-1 basis-40" />}
          >
            <ChevronRightIcon aria-hidden />
            <span className="mh-set-fold-words">
              <span>{title}</span>
              {summary ? <span className="mh-set-fold-summary">{summary}</span> : null}
            </span>
          </CollapsibleTrigger>
          {control ? (
            <div className="ms-auto flex max-w-full items-center py-1.5">{control}</div>
          ) : null}
        </div>
        {!open && collapsedContent ? (
          <div className="mh-set-indent empty:hidden">{collapsedContent}</div>
        ) : null}
        <CollapsiblePanel>
          <SettingsGroup className="mh-set-indent">{children}</SettingsGroup>
        </CollapsiblePanel>
      </Collapsible>
    </section>
  );
}
