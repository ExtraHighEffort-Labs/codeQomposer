import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon, PauseIcon, Settings2Icon } from "lucide-react";

import { Button } from "../ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { HEADROOM_PRESET_LABELS, HEADROOM_PRESET_NOTES, HEADROOM_PRESETS } from "./headroomPresets";
import { useHeadroomControls } from "./useHeadroom";

/** Changes or pauses the limits that hold work back. Renders nothing without permission. */
export function HeadroomAdjust({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const controls = useHeadroomControls(environmentId);
  if (!controls) return null;
  const { preset, saving, choosePreset, pause } = controls;

  return (
    <Menu>
      <MenuTrigger
        render={<Button size="compact" variant="outline" />}
        aria-label={gt`Adjust resource limits`}
        disabled={saving}
      >
        {gt({ context: "verb, opens resource limit choices" })`Adjust`}
        <ChevronDownIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup side="top" align="end" className="max-w-72">
        <MenuRadioGroup
          aria-label={gt`Resource preset`}
          value={preset}
          onValueChange={(value: string) => {
            const next = HEADROOM_PRESETS.find((candidate) => candidate === value);
            if (next && next !== preset) void choosePreset(next);
          }}
        >
          {HEADROOM_PRESETS.map((choice) => (
            <MenuRadioItem key={choice} value={choice} closeOnClick>
              <span className="flex items-center gap-3">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span dir="auto">{m(HEADROOM_PRESET_LABELS[choice])}</span>
                  <span dir="auto" className="text-muted-foreground text-xs">
                    {m(HEADROOM_PRESET_NOTES[choice])}
                  </span>
                </span>
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuSeparator />
        {pause && (
          <MenuItem onClick={() => void pause()}>
            <PauseIcon aria-hidden />
            {gt`Pause resource limits`}
          </MenuItem>
        )}
        <MenuItem
          onClick={() =>
            void navigate({
              to: "/settings/instructions",
              search: { machine: environmentId },
              hash: "resource-management",
            })
          }
        >
          <Settings2Icon aria-hidden />
          {gt`Resource settings`}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
