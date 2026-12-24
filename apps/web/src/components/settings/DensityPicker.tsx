import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import { PinIcon } from "lucide-react";
import { useState } from "react";
import {
  COMPACT_INTERFACE_QUERY,
  interfaceFontSizeAtom,
  resolveInterfaceFontSize,
} from "../../appearanceFonts";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useQuietThreadShells } from "../../state/entities";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { Radio, RadioGroup } from "../ui/radio-group";
import {
  APPEARANCE_PRESETS,
  type AppearancePreset,
  densityPreviewRows,
} from "./AppearanceOverview.logic";
import { useScopedSettings } from "./useScopedSettings";

export function DensityPicker({
  label,
  value,
  onChange,
}: {
  label: string;
  value: AppearancePreset | null;
  onChange: (preset: AppearancePreset) => void;
}) {
  const gt = useGT();
  const finePointer = useMediaQuery(COMPACT_INTERFACE_QUERY);
  const choices = [
    { id: "compact", title: gt`Compact` },
    { id: "balanced", title: gt`Balanced` },
    { id: "spacious", title: gt`Spacious` },
  ] as const;
  return (
    <RadioGroup
      aria-label={label}
      value={value ?? ""}
      onValueChange={(next) => {
        const choice = choices.find(({ id }) => id === next);
        if (choice) onChange(choice.id);
      }}
    >
      <div data-appearance-presets="">
        {choices.map(({ id, title }) => (
          <label key={id} data-selected={value === id ? "" : undefined}>
            <Radio value={id} aria-label={title} data-settings-search-control="" />
            <span>{title}</span>
            <small>{resolveInterfaceFontSize(APPEARANCE_PRESETS[id], finePointer)} px</small>
          </label>
        ))}
      </div>
    </RadioGroup>
  );
}

export function AppearancePreview() {
  const gt = useGT();
  const m = useMessages();
  const settings = useScopedSettings();
  const size = useAtomValue(interfaceFontSizeAtom);
  const shells = useQuietThreadShells();
  const rows = densityPreviewRows(shells, 2);
  const [now] = useState(() => Date.now());
  return (
    <figure data-appearance-preview="" data-spacing={settings.interfaceDensity}>
      <figcaption>
        {gt`Live preview`}
        <span>{gt`${{ size }} px · Code ${{ code: settings.fontSizeCode }} px`}</span>
      </figcaption>
      <div data-appearance-sample="">
        {rows.length === 0 ? (
          <span>{gt`New conversation`}</span>
        ) : (
          rows.map((row) => (
            <span key={row.key}>
              <span>{row.title}</span>
              {row.pinned ? (
                <PinIcon aria-label={gt`Pinned`} />
              ) : (
                <small>{formatCompactRelativeTime(row.updatedAt, m, now)}</small>
              )}
            </span>
          ))
        )}
        <code data-width={settings.chatWidth}>font-size: {size}px;</code>
      </div>
    </figure>
  );
}
