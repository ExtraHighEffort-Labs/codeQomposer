import type { DesignStarterId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ScanSearchIcon } from "lucide-react";
import { useId, useRef } from "react";

import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";

/** A design without a page: match or use the project's own style, or begin from a starter's. */
export function DesignStarters({
  started,
  hasStyle,
  hasTokens,
  projectStyle,
  ended,
  disabled,
  canScan,
  onRetry,
  onScan,
  onSample,
  onFresh,
  onStart,
}: {
  readonly started: boolean;
  /** Style files exist, but no page has been drawn. */
  readonly hasStyle: boolean;
  /** Without tokens.css only the agent can turn the style's rules into colors and fonts. */
  readonly hasTokens: boolean;
  /** Those style files, when they are the project's own. */
  readonly projectStyle: readonly string[] | null;
  /** The latest turn was to design, and ended without a page. */
  readonly ended: "finished" | "stopped" | null;
  readonly disabled: boolean;
  /** The agent can be asked to design now. */
  readonly canScan: boolean;
  readonly onRetry: () => void;
  readonly onScan: () => void;
  /** Adds a page to the style that is already here. */
  readonly onSample: () => void;
  readonly onFresh: () => void;
  /** Begins with the starter's page and its own style. */
  readonly onStart: (starter: DesignStarterId, name: string) => void;
}) {
  const gt = useGT();
  const labelId = useId();
  const looks = useRef<HTMLDivElement>(null);
  const starters = [
    { id: "default", name: gt`Neutral`, detail: gt`Plain, ready for anything` },
    { id: "warm-editorial", name: gt`Warm Editorial`, detail: gt`Serif headings, warm paper` },
    { id: "minimal-saas", name: gt`Minimal SaaS`, detail: gt`White space, hairlines` },
    { id: "dashboard", name: gt`Dashboard`, detail: gt`Compact, status first` },
  ] as const satisfies readonly { id: DesignStarterId; name: string; detail: string }[];
  return (
    <div className="cq-design-start">
      <Empty size="compact">
        <EmptyHeader>
          <EmptyTitle>
            {ended === "finished"
              ? gt`The agent finished without drawing a page`
              : ended === "stopped"
                ? gt`The agent stopped before it drew a page`
                : projectStyle
                  ? gt`Using this project's style`
                  : hasStyle
                    ? gt`The style is ready`
                    : gt`Set a style for this design`}
          </EmptyTitle>
          <EmptyDescription>
            {ended !== null
              ? gt`Its answer in the chat may say why. Ask for the page again, or start from one of these.`
              : projectStyle
                ? gt`From the project folder: ${{ files: projectStyle.join(", ") }}. Ask for a page in chat, or start from a sample page.`
                : hasStyle
                  ? gt`Ask for a page in chat, or start from a sample page in this style.`
                  : started
                    ? gt`Designs stay outside your project until you ask to build one. Match your project's look, or pick a starter.`
                    : gt`Your first message starts the design. Match your project's look, or pick a starter to begin from.`}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          {ended === null ? null : (
            <Button size="sm" disabled={disabled || !canScan} onClick={onRetry}>
              {gt`Ask for the page again`}
            </Button>
          )}
          {hasStyle ? (
            <div className="flex flex-wrap justify-center gap-2">
              <Button
                size="sm"
                variant={ended === null ? "default" : "outline"}
                disabled={disabled || (!hasTokens && !canScan)}
                onClick={onSample}
              >
                {gt`Start from a sample page`}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => {
                  // This button goes away with the style, and focus would go with it.
                  looks.current?.focus();
                  onFresh();
                }}
              >
                {gt`Start fresh`}
              </Button>
            </div>
          ) : (
            <Button
              size="sm"
              variant={ended === null ? "default" : "outline"}
              disabled={disabled || !canScan}
              onClick={onScan}
            >
              <ScanSearchIcon aria-hidden="true" />
              {gt`Scan this repo's style`}
            </Button>
          )}
          <p id={labelId} className={hasStyle ? "text-muted-foreground" : "sr-only"}>
            {hasStyle ? gt`Or use a starter's own look` : gt`Starters`}
          </p>
          <div
            ref={looks}
            className="cq-design-starters outline-none"
            role="group"
            aria-labelledby={labelId}
            tabIndex={-1}
          >
            {starters.map(({ id, name, detail }) => (
              <button key={id} type="button" disabled={disabled} onClick={() => onStart(id, name)}>
                <strong>{name}</strong>
                <span>{detail}</span>
              </button>
            ))}
          </div>
        </EmptyContent>
      </Empty>
    </div>
  );
}
