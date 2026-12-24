import {
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  MoonIcon,
  MoreHorizontalIcon,
  PenLineIcon,
  SunIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { useCustomThemes } from "../../hooks/useCustomThemes";
import { useEnvironmentThemeDefinitions } from "../../hooks/useEnvironmentTheme";
import { readThemeHalvesRaw, useTheme } from "../../hooks/useTheme";
import { textDirection } from "../../textDirection";
import {
  getThemeDefinition,
  getThemeModes,
  removeCustomThemes,
  serializeThemeFile,
  type ThemeAppearance,
  type ThemeDefinition,
  T3_CHAT_THEME,
  EMBER_THEME,
  GROVE_THEME,
  IRIS_THEME,
  OCEAN_THEME,
} from "../../themePalette";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Radio, RadioGroup } from "../ui/radio-group";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { AlpineArt } from "./AlpineArt";
import { deviceSystemName } from "./AppearanceOverview.logic";
import { ThemeImportDialog } from "./ThemeImportDialog";
import { SettingsSearchTarget, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useThemeEditorStore } from "./themeEditorStore";
import {
  STANDARD_THEME_CARDS,
  getThemeCardDefinition,
  type ThemeCardDefinition,
  type ThemeCardPreview,
  type ThemeMode,
} from "./ThemePreviewCircles";
import { ThemeWireframe } from "./ThemeWireframe";
import { T, useGT, plural, part } from "gt-react";

const STANDARD_THEME_CARD = STANDARD_THEME_CARDS[0]!;
const APPEARANCES = ["light", "dark"] as const;

const MAINTAINER_THEMES: ReadonlyArray<ThemeDefinition> = [
  T3_CHAT_THEME,
  GROVE_THEME,
  OCEAN_THEME,
  EMBER_THEME,
  IRIS_THEME,
];

function collectionVariantLabels(themes: ReadonlyArray<ThemeDefinition>): ReadonlyArray<string> {
  if (themes.length === 0) return [];
  const words = themes.map((theme) => theme.label.trim().split(/\s+/));
  const firstWords = words[0]!;
  const sharedWordCount = firstWords.findIndex((word, index) =>
    words.some((labelWords) => labelWords[index]?.toLocaleLowerCase() !== word.toLocaleLowerCase()),
  );
  const prefixLength = sharedWordCount === -1 ? firstWords.length - 1 : sharedWordCount;

  return themes.map((theme, index) => {
    const shortLabel = words[index]?.slice(Math.max(0, prefixLength)).join(" ").trim();
    return shortLabel || theme.label;
  });
}

function downloadThemeFile(filename: string, contents: string): void {
  const url = URL.createObjectURL(new Blob([contents], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  // Delay revocation so browsers can open the download stream.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function useThemeSaveFailureToast() {
  const gt = useGT();
  return () => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Couldn’t save theme selection`,
        description: gt`Try again.`,
      }),
    );
  };
}

const THEME_CHOICE_SCENES = { light: "morning", system: "dusk", dark: "night" } as const;

/** Light, dark, or whichever this device's system is using, each as a picture of the day. */
export function ThemeChoices() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const { appearanceMode, setAppearanceMode } = useTheme();
  const notifyThemeSaveFailure = useThemeSaveFailureToast();
  const colorScheme = setting("color-scheme");
  const system = deviceSystemName();
  const choices: ReadonlyArray<{ mode: ThemeMode; label: string; note?: string }> = [
    { mode: "light", label: gt`Day` },
    {
      mode: "system",
      label: gt`System`,
      note: system ? gt`Follows ${{ system }}` : gt`Follows this device`,
    },
    { mode: "dark", label: gt`Night` },
  ];
  return (
    <SettingsSection
      id="appearance"
      title={gt`Theme`}
      className="mh-set-appearance-lead"
      titleAction={<small data-appearance-scope="">{gt`This device`}</small>}
      headerAction={
        appearanceMode === "system" ? null : (
          <button
            type="button"
            data-appearance-reset=""
            onClick={() => {
              if (!setAppearanceMode("system")) notifyThemeSaveFailure();
            }}
          >
            {gt`Reset to System`}
          </button>
        )
      }
    >
      <SettingsSearchTarget {...colorScheme} className="mh-set-appearance-target">
        <RadioGroup
          aria-label={colorScheme.title}
          value={appearanceMode}
          onValueChange={(mode) => {
            if (!setAppearanceMode(mode as ThemeMode)) notifyThemeSaveFailure();
          }}
        >
          <div className="mh-set-appearance-choices">
            {choices.map(({ mode, label, note }) => (
              <label
                className="mh-set-appearance-choice"
                data-checked={appearanceMode === mode ? "" : undefined}
                key={mode}
              >
                <span className="mh-set-appearance-frame">
                  <span className="mh-set-appearance-art">
                    <AlpineArt kind="theme" scene={THEME_CHOICE_SCENES[mode]} />
                  </span>
                </span>
                <span className="mh-set-appearance-choice-label">
                  <Radio value={mode} data-settings-search-control="" />
                  {label}
                  {note ? <small>{note}</small> : null}
                </span>
              </label>
            ))}
          </div>
        </RadioGroup>
      </SettingsSearchTarget>
    </SettingsSection>
  );
}

/** Which appearances a theme is chosen for, in words. */
function useInUseLabel() {
  const gt = useGT();
  return (modes: ReadonlyArray<ThemeAppearance>) => {
    if (modes.length === 2) return gt`In use`;
    if (modes[0] === "light") return gt`In use for light`;
    if (modes[0] === "dark") return gt`In use for dark`;
    return null;
  };
}

/** One appearance of a theme, drawn in its own colors. Choosing it changes only that appearance. */
function ThemeHalf({
  label,
  preview,
  active,
  onUse,
}: {
  label: string;
  preview: ThemeCardPreview;
  active: boolean;
  onUse: () => void;
}) {
  const gt = useGT();
  const { mode, colors } = preview;
  return (
    <>
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            className="mh-set-appearance-half"
            aria-label={
              mode === "light" ? gt`Use ${{ label }} light mode` : gt`Use ${{ label }} dark mode`
            }
            aria-pressed={active}
            onClick={onUse}
          >
            <ThemeWireframe colors={colors} />
            {active ? <CheckIcon aria-hidden /> : null}
          </button>
        }
        label={mode === "light" ? gt`Use for light mode only` : gt`Use for dark mode only`}
      />
      <span aria-hidden className="mh-set-appearance-mode">
        {mode === "light" ? <SunIcon /> : <MoonIcon />}
      </span>
    </>
  );
}

type ThemeActions = {
  onUse: () => void;
  onUseMode: (mode: ThemeAppearance) => void;
  onDuplicate: () => void;
  onEdit?: () => void;
  onDownload?: () => void;
  onRemove?: () => void;
};

function ThemeMenu({ card, actions }: { card: ThemeCardDefinition; actions: ThemeActions }) {
  const gt = useGT();
  const { onUse, onUseMode, onDuplicate, onEdit, onDownload, onRemove } = actions;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            aria-label={gt`Actions for ${{ label: card.label }}`}
            size="icon-sm"
            variant="ghost-muted"
          />
        }
      >
        <MoreHorizontalIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        {card.previews.length > 1 ? (
          <MenuItem onClick={onUse}>
            <T>Use for light and dark</T>
          </MenuItem>
        ) : null}
        {card.previews.map((preview) => (
          <MenuItem key={preview.mode} onClick={() => onUseMode(preview.mode)}>
            {preview.mode === "light" ? gt`Use for light only` : gt`Use for dark only`}
          </MenuItem>
        ))}
        <MenuSeparator />
        {onEdit ? (
          <MenuItem onClick={onEdit}>
            <PenLineIcon />
            <T>Edit theme</T>
          </MenuItem>
        ) : null}
        <MenuItem onClick={onDuplicate}>
          <CopyIcon />
          <T>Duplicate theme</T>
        </MenuItem>
        {onDownload ? (
          <MenuItem onClick={onDownload}>
            <UploadIcon />
            <T>Export theme file</T>
          </MenuItem>
        ) : null}
        {onRemove ? (
          <>
            <MenuSeparator />
            <MenuItem variant="destructive" onClick={onRemove}>
              <Trash2Icon />
              <T>Remove theme</T>
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

/** A theme's name, what it is in use for, and one miniature per appearance. */
function ThemeLine({
  id,
  name,
  useLabel,
  hint,
  pressed,
  onUse,
  note,
  light,
  dark,
  menu,
}: {
  id: string;
  name: string;
  useLabel: string;
  hint: string;
  pressed: boolean;
  onUse: () => void;
  note: ReactNode;
  light: ReactNode;
  dark: ReactNode;
  menu: ReactNode;
}) {
  return (
    <div className="mh-set-appearance-theme" data-theme-library-card={id}>
      <div className="mh-set-appearance-name">
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              aria-label={useLabel}
              aria-pressed={pressed}
              dir={typeof name === "string" ? textDirection(name) : undefined}
              onClick={onUse}
            >
              {name}
            </button>
          }
          label={hint}
        />
        {note ? <span className="mh-set-appearance-note">{note}</span> : null}
      </div>
      <span className="mh-set-appearance-cell" data-mode="light">
        {light}
      </span>
      <span className="mh-set-appearance-cell" data-mode="dark">
        {dark}
      </span>
      <span className="mh-set-appearance-end">{menu}</span>
    </div>
  );
}

function ThemeRow({
  card,
  name,
  origin,
  pickedModes,
  actions,
}: {
  card: ThemeCardDefinition;
  /** What the row shows when its full label repeats the name above it. */
  name?: string;
  origin?: string;
  pickedModes: ReadonlyArray<ThemeAppearance>;
  actions: ThemeActions;
}) {
  const gt = useGT();
  const inUseLabel = useInUseLabel();
  const activeModes = card.previews
    .map((preview) => preview.mode)
    .filter((mode) => pickedModes.includes(mode));
  const inUse = inUseLabel(activeModes);
  const only = card.previews.length === 1 ? card.previews[0]!.mode : null;
  const half = (mode: ThemeAppearance) => {
    const preview = card.previews.find((candidate) => candidate.mode === mode);
    return preview ? (
      <ThemeHalf
        label={card.label}
        preview={preview}
        active={activeModes.includes(mode)}
        onUse={() => actions.onUseMode(mode)}
      />
    ) : null;
  };
  return (
    <li>
      <ThemeLine
        id={card.id}
        name={name ?? card.label}
        useLabel={gt`Use ${{ label: card.label }} theme`}
        hint={
          only === null
            ? gt`Use for both light and dark`
            : only === "light"
              ? gt`Use for light mode only`
              : gt`Use for dark mode only`
        }
        pressed={activeModes.length === card.previews.length}
        onUse={actions.onUse}
        note={
          inUse || only || origin ? (
            <>
              {inUse ? (
                <b>{inUse}</b>
              ) : only ? (
                <span>{only === "light" ? gt`Light only` : gt`Dark only`}</span>
              ) : null}
              {origin ? <span>{origin}</span> : null}
            </>
          ) : null
        }
        light={half("light")}
        dark={half("dark")}
        menu={<ThemeMenu card={card} actions={actions} />}
      />
    </li>
  );
}

/** Themes that came together, such as one extension's variants. */
function ThemeCollection({
  themes,
  pickedModesFor,
  actionsFor,
  onRemove,
}: {
  themes: ReadonlyArray<ThemeDefinition>;
  pickedModesFor: (themeId: string) => ReadonlyArray<ThemeAppearance>;
  actionsFor: (theme: ThemeDefinition) => ThemeActions;
  onRemove: () => void;
}) {
  const gt = useGT();
  const inUseLabel = useInUseLabel();
  const [open, setOpen] = useState(false);
  const label = themes[0]!.collection?.label ?? themes[0]!.label;
  const variantLabels = collectionVariantLabels(themes);
  const variantsFor = (mode: ThemeAppearance) =>
    themes.filter((theme) => getThemeModes(theme).includes(mode));
  const chosenFor = (mode: ThemeAppearance) =>
    variantsFor(mode).find((theme) => pickedModesFor(theme.id).includes(mode));
  const inUse = inUseLabel(APPEARANCES.filter((mode) => chosenFor(mode) !== undefined));
  const firstVariantsInUse = APPEARANCES.every((mode) => {
    const first = variantsFor(mode)[0];
    return first === undefined || pickedModesFor(first.id).includes(mode);
  });
  const chooseFirstVariants = () => {
    for (const mode of APPEARANCES) {
      const first = variantsFor(mode)[0];
      if (first) actionsFor(first).onUseMode(mode);
    }
  };
  // Each appearance shows its chosen variant, or the first one it could use.
  const half = (mode: ThemeAppearance) => {
    const chosen = chosenFor(mode);
    const theme = chosen ?? variantsFor(mode)[0];
    const preview =
      theme && getThemeCardDefinition(theme).previews.find((candidate) => candidate.mode === mode);
    return theme && preview ? (
      <ThemeHalf
        label={theme.label}
        preview={preview}
        active={chosen !== undefined}
        onUse={() => actionsFor(theme).onUseMode(mode)}
      />
    ) : null;
  };
  return (
    <li>
      <Collapsible open={open} onOpenChange={setOpen}>
        <ThemeLine
          id={themes[0]!.collection?.id ?? themes[0]!.id}
          name={label}
          useLabel={gt`Use ${{ label }} theme`}
          hint={gt`Use the first variants for light and dark`}
          pressed={firstVariantsInUse}
          onUse={chooseFirstVariants}
          note={
            <>
              {inUse ? <b>{inUse}</b> : null}
              <CollapsibleTrigger
                render={<button type="button" className="mh-set-fold-title" />}
                aria-label={gt`${plural(
                  { count: themes.length },
                  {
                    one: part`${{ count: themes.length }} variant of ${{ label }}`,
                    other: part`${{ count: themes.length }} variants of ${{ label }}`,
                  },
                )}`}
              >
                <ChevronRightIcon aria-hidden />
                {gt`${plural(
                  { count: themes.length },
                  {
                    one: part`${{ count: themes.length }} variant`,
                    other: part`${{ count: themes.length }} variants`,
                  },
                )}`}
              </CollapsibleTrigger>
            </>
          }
          light={half("light")}
          dark={half("dark")}
          menu={
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    aria-label={gt`Actions for ${{ label }}`}
                    size="icon-sm"
                    variant="ghost-muted"
                  />
                }
              >
                <MoreHorizontalIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={chooseFirstVariants}>
                  <T>Use the first variants for light and dark</T>
                </MenuItem>
                <MenuSeparator />
                <MenuItem variant="destructive" onClick={onRemove}>
                  <Trash2Icon />
                  <T>Remove themes</T>
                </MenuItem>
              </MenuPopup>
            </Menu>
          }
        />
        <CollapsiblePanel>
          <ul className="mh-set-appearance-themes mh-set-indent">
            {themes.map((theme, index) => (
              <ThemeRow
                key={theme.id}
                card={getThemeCardDefinition(theme)}
                name={variantLabels[index] ?? theme.label}
                pickedModes={pickedModesFor(theme.id)}
                actions={actionsFor(theme)}
              />
            ))}
          </ul>
        </CollapsiblePanel>
      </Collapsible>
    </li>
  );
}

export function ThemeLibrary() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const {
    appearanceMode,
    refreshTheme,
    resolvedTheme,
    setTheme,
    setThemeHalf,
    theme,
    themeHalves,
  } = useTheme();
  const customThemes = useCustomThemes();
  const environmentThemes = useEnvironmentThemeDefinitions();
  const openThemeEditor = useThemeEditorStore((store) => store.openThemeEditor);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [themeRemovalTarget, setThemeRemovalTarget] = useState<{
    theme: ThemeDefinition;
    collectionThemes: ReadonlyArray<ThemeDefinition>;
  } | null>(null);
  const [isThemeRemovalOpen, setIsThemeRemovalOpen] = useState(false);
  const [themeIdsToRemove, setThemeIdsToRemove] = useState<ReadonlyArray<string>>([]);
  const removeDialogTheme = themeRemovalTarget?.theme;
  const removeDialogCollectionThemes = themeRemovalTarget?.collectionThemes ?? [];
  const canRemoveCollection = removeDialogCollectionThemes.length > 1;
  const removeDialogCollectionLabel =
    removeDialogTheme?.collection?.label ?? removeDialogTheme?.label;

  const notifyThemeSaveFailure = useThemeSaveFailureToast();

  const notifyThemeRemovalFailure = () => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Couldn’t remove theme`,
        description: gt`Try again.`,
      }),
    );
  };

  const persistTheme = (nextTheme: string) => {
    const didSave = setTheme(nextTheme);
    if (!didSave) notifyThemeSaveFailure();
    return didSave;
  };

  const requestRemoval = (
    customTheme: ThemeDefinition,
    collectionThemes: ReadonlyArray<ThemeDefinition>,
    selectedIds: ReadonlyArray<string>,
  ) => {
    setThemeRemovalTarget({ theme: customTheme, collectionThemes });
    setThemeIdsToRemove(selectedIds);
    setIsThemeRemovalOpen(true);
  };

  const handleConfirmRemoveTheme = () => {
    if (!themeRemovalTarget) return;
    const removedIds = new Set(themeIdsToRemove);
    if (removedIds.size === 0) return;
    const removesBase = removedIds.has(getThemeDefinition(theme)?.id ?? "");
    // Read raw halves before persistTheme clears them; themeHalves omits published themes not yet streamed
    // in.
    const storedHalves = readThemeHalvesRaw();
    if (removesBase && !persistTheme(appearanceMode === "system" ? "system" : appearanceMode)) {
      return;
    }
    for (const appearance of APPEARANCES) {
      const half = storedHalves[appearance];
      if (half === undefined) continue;
      const next = half && removedIds.has(half) ? null : removesBase ? half : undefined;
      if (next !== undefined && !setThemeHalf(appearance, next)) {
        notifyThemeRemovalFailure();
        return;
      }
    }
    try {
      removeCustomThemes([...removedIds]);
    } catch {
      notifyThemeRemovalFailure();
      return;
    }
    setIsThemeRemovalOpen(false);
  };

  const baseCardId = getThemeDefinition(theme)?.id ?? null;
  const lightOwner = themeHalves?.light ?? baseCardId;
  const darkOwner = themeHalves?.dark ?? baseCardId;

  const assignHalf = (appearance: ThemeAppearance, cardId: string | null) => {
    const otherAppearance = appearance === "light" ? "dark" : "light";
    // To restore one default appearance, move the themed base to the opposite explicit half.
    if (cardId === null && baseCardId !== null) {
      // Read raw before persistTheme clears the mix; unstreamed published halves must not fall back to the
      // base.
      const otherOwner = readThemeHalvesRaw()[otherAppearance] ?? baseCardId;
      if (!persistTheme(appearanceMode === "system" ? "system" : appearanceMode)) return;
      if (!setThemeHalf(otherAppearance, otherOwner)) {
        setTheme(theme);
        notifyThemeSaveFailure();
      }
      return;
    }
    if (!setThemeHalf(appearance, cardId)) {
      notifyThemeSaveFailure();
    }
  };

  const activeThemeForAppearance =
    getThemeDefinition((resolvedTheme === "light" ? lightOwner : darkOwner) ?? "") ?? null;

  const pickedModesFor = (cardId: string | null): ThemeAppearance[] => {
    const modes: ThemeAppearance[] = [];
    if (lightOwner === cardId) modes.push("light");
    if (darkOwner === cardId) modes.push("dark");
    return modes;
  };

  const duplicate = (label: string, seedThemeId: string | null) =>
    openThemeEditor({
      editingThemeId: null,
      seedThemeId,
      seedName: gt`${{ label }} copy`,
      initialAppearance: resolvedTheme,
    });

  const actionsFor = (definition: ThemeDefinition): ThemeActions => ({
    onUse: () => {
      const modes = getThemeModes(definition);
      if (modes.length === 1) assignHalf(modes[0]!, definition.id);
      else persistTheme(definition.id);
    },
    onUseMode: (mode) => assignHalf(mode, definition.id),
    onDuplicate: () => duplicate(definition.label, definition.id),
  });

  const customActionsFor = (
    customTheme: ThemeDefinition,
    collectionThemes: ReadonlyArray<ThemeDefinition>,
  ): ThemeActions => ({
    ...actionsFor(customTheme),
    onEdit: () =>
      openThemeEditor({
        editingThemeId: customTheme.id,
        seedThemeId: null,
        seedName: null,
        initialAppearance: resolvedTheme,
      }),
    onDownload: () => downloadThemeFile(`${customTheme.id}.json`, serializeThemeFile(customTheme)),
    onRemove: () => requestRemoval(customTheme, collectionThemes, [customTheme.id]),
  });

  const customThemeCollections = [
    ...customThemes
      .reduce((groups, customTheme) => {
        const groupId = customTheme.collection
          ? `collection:${customTheme.collection.id}`
          : `theme:${customTheme.id}`;
        const group = groups.get(groupId);
        if (group) group.push(customTheme);
        else groups.set(groupId, [customTheme]);
        return groups;
      }, new Map<string, ThemeDefinition[]>())
      .entries(),
  ];

  return (
    <>
      <SettingsSection
        id="theme"
        title={setting("theme").title}
        description={gt`Choose a theme by its name, or one for light and another for dark.`}
        headerAction={
          <>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                openThemeEditor({
                  editingThemeId: null,
                  seedThemeId: activeThemeForAppearance?.id ?? null,
                  seedName: null,
                  initialAppearance: resolvedTheme,
                })
              }
            >
              <T>Create theme</T>
            </Button>
            <Button size="sm" variant="outline" onClick={() => setIsImportOpen(true)}>
              <T>Add theme</T>
            </Button>
          </>
        }
      >
        <div className="mh-set-appearance-heads" aria-hidden>
          <span />
          <span>{gt`Light`}</span>
          <span>{gt`Dark`}</span>
          <span />
        </div>
        <ul className="mh-set-appearance-themes">
          <ThemeRow
            card={STANDARD_THEME_CARD}
            pickedModes={pickedModesFor(null)}
            actions={{
              onUse: () => persistTheme(appearanceMode === "system" ? "system" : appearanceMode),
              onUseMode: (mode) => assignHalf(mode, null),
              onDuplicate: () => duplicate(STANDARD_THEME_CARD.label, null),
            }}
          />
          {MAINTAINER_THEMES.map((definition) => (
            <ThemeRow
              key={definition.id}
              card={getThemeCardDefinition(definition)}
              pickedModes={pickedModesFor(definition.id)}
              actions={actionsFor(definition)}
            />
          ))}
          {environmentThemes
            .filter(
              // Saved themes win id resolution; show only their row to avoid duplicate keys.
              (definition) => !customThemes.some((custom) => custom.id === definition.id),
            )
            .map((definition) => (
              <ThemeRow
                key={definition.id}
                card={getThemeCardDefinition(definition)}
                origin={gt`From the environment`}
                pickedModes={pickedModesFor(definition.id)}
                actions={actionsFor(definition)}
              />
            ))}
          {customThemeCollections.map(([collectionId, themes]) =>
            themes.length > 1 ? (
              <ThemeCollection
                key={collectionId}
                themes={themes}
                pickedModesFor={pickedModesFor}
                actionsFor={(customTheme) => customActionsFor(customTheme, themes)}
                onRemove={() => requestRemoval(themes[0]!, themes, [])}
              />
            ) : (
              <ThemeRow
                key={collectionId}
                card={getThemeCardDefinition(themes[0]!)}
                pickedModes={pickedModesFor(themes[0]!.id)}
                actions={customActionsFor(themes[0]!, themes)}
              />
            ),
          )}
        </ul>
      </SettingsSection>

      <ThemeImportDialog
        onImportedMany={(importedThemes, { updated }) => {
          if (updated) refreshTheme();
          const title = updated
            ? gt`${plural(
                { count: importedThemes.length },
                {
                  "=1": part`${{ label: importedThemes[0]!.label }} updated`,
                  other: part`${{ count: importedThemes.length }} themes updated`,
                },
              )}`
            : gt`${plural(
                { count: importedThemes.length },
                {
                  "=1": part`${{ label: importedThemes[0]!.label }} added`,
                  other: part`${{ count: importedThemes.length }} themes added`,
                },
              )}`;
          toastManager.add(
            stackedThreadToast({
              type: "success",
              title,
              description: importedThemes.map((imported) => imported.label).join(", "),
            }),
          );
        }}
        onImported={(importedTheme) => {
          const modes = getThemeModes(importedTheme);
          if (modes.length === 1) {
            assignHalf(modes[0]!, importedTheme.id);
            toastManager.add(
              stackedThreadToast({
                type: "success",
                title: gt`${{ label: importedTheme.label }} added`,
                description:
                  modes[0] === "light"
                    ? gt`It’s now your light theme.`
                    : gt`It’s now your dark theme.`,
              }),
            );
            return true;
          }
          if (!persistTheme(importedTheme.id)) return false;
          toastManager.add(
            stackedThreadToast({
              type: "success",
              title: gt`${{ label: importedTheme.label }} added`,
              description: gt`It’s now active.`,
            }),
          );
          return true;
        }}
        onOpenChange={setIsImportOpen}
        open={isImportOpen}
      />
      <AlertDialog open={isThemeRemovalOpen} onOpenChange={setIsThemeRemovalOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {canRemoveCollection
                ? gt`Remove themes from “${{ removeDialogCollectionLabel }}”?`
                : gt`Remove “${{ label: removeDialogTheme?.label }}”?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {canRemoveCollection
                ? gt`Choose the variants to remove. Adding the extension again brings them back.`
                : gt`Export it first if you may want it again.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {canRemoveCollection ? (
            <div className="mh-set-appearance-remove">
              {removeDialogCollectionThemes.map((customTheme) => (
                <label className="mh-set-item" key={customTheme.id}>
                  <Checkbox
                    checked={themeIdsToRemove.includes(customTheme.id)}
                    onCheckedChange={(checked) =>
                      setThemeIdsToRemove((current) =>
                        checked
                          ? [...current, customTheme.id]
                          : current.filter((themeId) => themeId !== customTheme.id),
                      )
                    }
                  />
                  <span className="mh-set-item-body">
                    <span dir="auto" className="mh-set-item-title">
                      {customTheme.label}
                    </span>
                  </span>
                  <span className="mh-set-item-end">
                    {getThemeCardDefinition(customTheme).previews.map((preview) => (
                      <ThemeWireframe colors={preview.colors} key={preview.mode} />
                    ))}
                  </span>
                </label>
              ))}
            </div>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              disabled={themeIdsToRemove.length === 0}
              variant="destructive"
              onClick={handleConfirmRemoveTheme}
            >
              {canRemoveCollection
                ? themeIdsToRemove.length > 0
                  ? gt`Remove selected (${{ count: themeIdsToRemove.length }})`
                  : gt`Remove selected`
                : gt`Remove theme`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
