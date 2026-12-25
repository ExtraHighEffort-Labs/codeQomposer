import type { ServerProviderFeatureSupport } from "@t3tools/contracts";
import { CircleCheckIcon, CircleMinusIcon, CircleSlashIcon } from "lucide-react";
import { useGT } from "gt-react";

import { ProviderAgentPart } from "./ProviderAgentPart";
import { SettingsRow } from "./settingsLayout";

/** What the running version of a provider can do. What needs a word has its own row. */
export function ProviderFeatureSupport({
  features,
}: {
  readonly features: ReadonlyArray<ServerProviderFeatureSupport>;
}) {
  const gt = useGT();
  const works = features.filter(
    (feature) => feature.status === "available" && feature.detail === undefined,
  );
  const rest = [
    ...features.filter((feature) => feature.status === "available" && feature.detail !== undefined),
    ...features.filter((feature) => feature.status === "limited"),
    ...features.filter((feature) => feature.status === "unavailable"),
  ];
  return (
    <ProviderAgentPart title={gt`What works`}>
      {works.length > 0 ? (
        <SettingsRow
          title={
            <span className="inline-flex items-center gap-1.5">
              <CircleCheckIcon aria-hidden className="size-3.5 text-success-foreground" />
              {gt({ context: "provider features" })`Available`}
            </span>
          }
          description={works.map((feature) => feature.label).join(" · ")}
        />
      ) : null}
      {rest.map((feature) => {
        const available = feature.status === "available";
        const limited = feature.status === "limited";
        const Icon = available ? CircleCheckIcon : limited ? CircleMinusIcon : CircleSlashIcon;
        return (
          <SettingsRow
            key={feature.id}
            title={
              <span className="inline-flex items-center gap-1.5">
                <Icon
                  aria-hidden
                  className={
                    available
                      ? "size-3.5 text-success-foreground"
                      : "size-3.5 text-muted-foreground"
                  }
                />
                {feature.label}
              </span>
            }
            description={feature.detail}
            control={
              <span className="text-xs text-muted-foreground">
                {available
                  ? gt({ context: "provider features" })`Available`
                  : limited
                    ? gt({ context: "provider feature" })`Limited`
                    : gt({ context: "provider feature" })`Not available`}
              </span>
            }
          />
        );
      })}
    </ProviderAgentPart>
  );
}
