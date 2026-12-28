import type { FeatureKey } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { useGT } from "gt-react";

import { FeatureChecklist } from "../features/FeatureChecklist";
import { SettingsPageContainer, SettingsSearchTarget } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { featureSettingId } from "./settingsSearch";

function wrapOption(feature: FeatureKey, option: ReactNode) {
  return <SettingsSearchTarget id={featureSettingId(feature)}>{option}</SettingsSearchTarget>;
}

export function FeaturesSettingsPanel() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  return (
    <SettingsPageContainer>
      <FeatureChecklist
        environmentId={environment?.environmentId}
        label={gt`Optional features`}
        wrapOption={wrapOption}
      />
    </SettingsPageContainer>
  );
}
