import { Link } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";

import { FEATURE_OPTIONS } from "../features/featureOptions";
import { Button } from "../ui/button";
import { SettingsPageContainer } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { settingsTargetFeature } from "./settingsSearch";
import { useSettingsFeatures } from "./useSettingsFeatures";

/** Offers to turn on the feature a page, or the setting a link names, belongs to while it is off. */
export function SettingsFeatureGate({
  pathname,
  hash,
  children,
}: {
  readonly pathname: string;
  readonly hash: string;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environment } = useSettingsScope();
  const { features, canChange, isManaged, organization, save } = useSettingsFeatures();
  const enabledHereRef = useRef(false);
  const feature = settingsTargetFeature(pathname, hash);
  const off = feature !== null && environment?.serverConfig != null && !features[feature];

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Enable leaves with the notice, so focus moves to the page it opened
  useLayoutEffect(() => {
    if (off || !enabledHereRef.current) return;
    enabledHereRef.current = false;
    // A setting named by the link may already have taken the focus.
    if (document.activeElement && document.activeElement !== document.body) return;
    document.querySelector<HTMLElement>(".mh-set-body .mh-set-head h1")?.focus();
  }, [off]);

  if (!off) return children;
  const name = m(FEATURE_OPTIONS[feature].label);
  const enableable = canChange(feature);
  return (
    <SettingsPageContainer>
      <div className="mh-set-notice" role="note">
        <p>
          <strong>{gt`${{ feature: name }} is off.`}</strong>{" "}
          {enableable
            ? gt`Enable it to see these settings.`
            : isManaged(feature)
              ? gt`Managed by ${{ organization }}.`
              : gt`This connection cannot change features.`}
        </p>
        <div>
          <Button size="sm" variant="ghost" render={<Link to="/settings/features" replace />}>
            {gt`See all features`}
          </Button>
          {enableable ? (
            <Button
              size="sm"
              onClick={() => {
                enabledHereRef.current = true;
                save({ [feature]: true });
              }}
            >
              {gt`Enable ${{ feature: name }}`}
            </Button>
          ) : null}
        </div>
      </div>
    </SettingsPageContainer>
  );
}
