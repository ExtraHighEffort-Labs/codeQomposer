import { HOSTED_APP_CHANNEL } from "~/branding";
import { isElectron } from "~/env";
import { isMacPlatform, isWindowsPlatform, normalizeSearchText } from "~/lib/utils";
import {
  STATIC_KEYBINDING_COMMANDS,
  type EnvironmentId,
  type FeatureKey,
  type FeatureSettings,
  type KeybindingCommand,
} from "@t3tools/contracts";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import {
  sourceControlClients,
  type SourceControlDefinition,
} from "@t3tools/client-runtime/source-control-clients";
import { DEFAULT_KEYBINDINGS } from "@t3tools/shared/keybindings";
import * as Schema from "effect/Schema";
import { getLocale, mSource, msg, useMessages, type Msg } from "gt-react";
import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "../../appearanceFonts";
import { writeLocalStorageValue } from "../../hooks/useLocalStorage";
import type { MessageResolver } from "../../i18n/messages";
import { FEATURE_OPTIONS } from "../features/featureOptions";
import { commandLabel } from "./KeybindingsSettings.logic";
import type { ResolvedSettingsScope } from "./settingsScope";

export type SettingsPath = keyof typeof SETTINGS_SECTION_LABELS;

export type SettingsSearchScope =
  | "environment"
  | "environment-defaults"
  | "project-defaults"
  | "project"
  | "checkout"
  | "connections";

export interface SettingsSearchItem {
  readonly id: string;
  readonly title: string | Msg;
  readonly to: SettingsPath;
  readonly targetId?: string;
  readonly keybindingCommand?: KeybindingCommand;
  readonly searchTerms?: ReadonlyArray<string | Msg>;
  readonly scope?: SettingsSearchScope | null;
  readonly desktopOnly?: boolean;
  readonly macOnly?: boolean;
  readonly windowsOnly?: boolean;
  readonly releaseChannelOnly?: boolean;
  readonly secretProvidersOnly?: boolean;
  readonly cloudOnly?: boolean;
  readonly environmentOnly?: boolean;
  readonly providerSettingsOnly?: boolean;
  readonly localBackendManagementOnly?: boolean;
  readonly localEnvironmentOnly?: boolean;
  readonly primaryEnvironmentOnly?: boolean;
  readonly wslAvailableOnly?: boolean;
  readonly managedTunnelOnly?: boolean;
  readonly peerLinksOnly?: boolean;
  readonly fastWorktreeCheckoutOnly?: boolean;
  readonly deleteOldToolCallsOnly?: boolean;
  readonly agentFeedbackOnly?: boolean;
  readonly autoCollaborateOnly?: boolean;
  readonly telemetryOnly?: boolean;
  readonly textGeneratorsOnly?: boolean;
  readonly webPushOnly?: boolean;
  readonly secondary?: boolean;
  readonly requiresThreadAutoSettlement?: boolean;
  /** The optional feature it belongs to. Search still finds it while that is off, to offer it. */
  readonly feature?: FeatureKey;
}

export interface SettingsSearchAvailability {
  readonly supportedFeatures?: readonly FeatureKey[];
  readonly localEnvironmentDisabled?: boolean;
  readonly hasCloudPublicConfig: boolean;
  readonly hasEnvironment: boolean;
  readonly hasProviderSettingsEnvironment: boolean;
  readonly canManageLocalBackend: boolean;
  readonly isWslSettingsRowVisible: boolean;
  readonly hasThreadAutoSettlement: boolean;
  readonly managedTunnelActive?: boolean;
  readonly hasPeerLinkHost?: boolean;
  readonly hasFastWorktreeCheckoutEnvironment?: boolean;
  readonly hasDeleteOldToolCallsEnvironment?: boolean;
  readonly hasAgentFeedbackEnvironment?: boolean;
  readonly hasAutoCollaborateEnvironment?: boolean;
  readonly hasTelemetryReceiver?: boolean;
  /** An environment without a provider allow-list, which hides text generators. */
  readonly hasTextGeneratorsEnvironment?: boolean;
  readonly hasPrimaryEnvironment?: boolean;
  readonly hasSecretProvidersEnvironment?: boolean;
  /** A browser whose own server can push alerts to it. */
  readonly hasWebPush?: boolean;
}

export const SETTINGS_SECTION_LABELS = {
  "/settings/diagnostics": msg("Diagnostics"),
  "/settings/projects": msg("Workspace"),
  "/settings/tools": msg("Tools & MCP"),
  "/settings/general": msg("General"),
  "/settings/features": msg("Features"),
  "/settings/appearance": msg("Appearance"),
  "/settings/chat": msg("Composer and messages"),
  "/settings/keybindings": msg("Keyboard shortcuts"),
  "/settings/snap-shot": msg("SnapShots"),
  "/settings/providers": msg("Providers & models"),
  "/settings/instructions": msg("Agents"),
  "/settings/knowledge": msg("Knowledge"),
  "/settings/limits": msg("Usage limits"),
  "/settings/threads": msg("Conversations"),
  "/settings/browser": msg("Browser"),
  "/settings/devices": msg("Devices"),
  "/settings/scheduled-tasks": msg("Scheduled tasks"),
  "/settings/source-control": msg("Source Control"),
  "/settings/worktrees": msg("Worktrees"),
  "/settings/connections": msg("Connections"),
  "/settings/access": msg("Sharing and access"),
  "/settings/secrets": msg("Secrets"),
  "/settings/maintenance": msg("Advanced"),
  "/settings/labs": msg("Labs"),
  "/settings/about": msg("About"),
  "/settings/voice": msg("Voice"),
  "/settings/archived": msg("Archive"),
  "/settings/open-source-licenses": msg("Open source licenses"),
} as const;

/** One line under each page's title: what a person finds there. */
export const SETTINGS_PAGE_DESCRIPTIONS: Readonly<Record<SettingsPath, string>> = {
  "/settings/general": msg("Startup, notifications, sidebar, confirmations, time and updates."),
  "/settings/features": msg("Choose which tools show alongside your conversations."),
  "/settings/knowledge": msg("Markdown vaults, project folders, pinned notes and write access."),
  "/settings/appearance": msg("Color, themes, type and layout on this device."),
  "/settings/keybindings": msg("Every shortcut, and when it applies."),
  "/settings/voice": msg("Dictation, transcription and the words it should know."),
  "/settings/providers": msg(
    "The agents codeQomposer can use, with their accounts, models and runtime.",
  ),
  "/settings/instructions": msg(
    "What agents and text models are told, and how much context a conversation keeps.",
  ),
  "/settings/limits": msg(
    "What happens when a provider runs out of usage, and where usage is read from.",
  ),
  "/settings/scheduled-tasks": msg("Prompts that run on a schedule or when a service calls."),
  "/settings/threads": msg("How conversations start, snooze and settle."),
  "/settings/chat": msg("Writing messages, follow-ups and what a conversation shows."),
  "/settings/projects": msg("Projects, worktrees, layout, terminal and Preview."),
  "/settings/tools": msg("Integrations, MCP servers and the tools agents can use."),
  "/settings/source-control": msg("Git hosts, issue trackers, commits and pull requests."),
  "/settings/worktrees": msg(
    "Where worktrees go, how branches are named and when they are cleaned up.",
  ),
  "/settings/browser": msg("The browser you and your agents share."),
  "/settings/snap-shot": msg("Capture a window and attach it to a draft."),
  "/settings/devices": msg("Simulators and devices agents can use."),
  "/settings/connections": msg("The machines this app can work on."),
  "/settings/access": msg("Who and what may connect to this machine."),
  "/settings/secrets": msg("Where agents and settings read secrets from."),
  "/settings/maintenance": msg("Health, diagnostics, privacy and maintenance."),
  "/settings/diagnostics": msg("Processes, resource use and traces of an environment."),
  "/settings/archived": msg("Conversations you archived, by project."),
  "/settings/labs": msg("Features that are still being tried out."),
  "/settings/about": msg("Version, support, privacy and licenses."),
  "/settings/open-source-licenses": msg("Upstream and third-party license notices."),
};

const PREVIOUS_LABELS: Readonly<Partial<Record<SettingsPath, string>>> = {
  "/settings/projects": "Projects",
  "/settings/providers": "Providers and models",
  "/settings/instructions": "Instructions and context",
  "/settings/limits": "Limit settings",
  "/settings/threads": "Conversation behavior",
  "/settings/connections": "Environments Machines Sharing and access",
  "/settings/source-control": "Source control and issues",
  "/settings/maintenance": "Updates and maintenance",
  "/settings/browser": "Preview and browser",
  "/settings/chat": "Chat and output",
  "/settings/voice": "Voice and dictation",
};

export interface SettingsNavEntry {
  readonly to: SettingsPath;
  readonly label: string;
  /** Listed under the entry while it is the open one. */
  readonly subPages: ReadonlyArray<SettingsPath>;
}

function pageEntry(to: SettingsPath, ...subPages: ReadonlyArray<SettingsPath>): SettingsNavEntry {
  return { to, label: SETTINGS_SECTION_LABELS[to], subPages };
}

export const SETTINGS_NAV_GROUPS = [
  {
    heading: msg("Preferences"),
    entries: [
      pageEntry("/settings/general"),
      pageEntry("/settings/features"),
      pageEntry("/settings/threads", "/settings/chat", "/settings/voice", "/settings/archived"),
      pageEntry("/settings/appearance"),
      pageEntry("/settings/keybindings"),
    ],
  },
  {
    heading: msg("Development"),
    entries: [
      pageEntry("/settings/providers", "/settings/limits"),
      pageEntry("/settings/instructions"),
      pageEntry("/settings/knowledge"),
      pageEntry("/settings/tools"),
      pageEntry(
        "/settings/projects",
        "/settings/worktrees",
        "/settings/browser",
        "/settings/devices",
        "/settings/snap-shot",
      ),
      pageEntry("/settings/source-control"),
    ],
  },
  {
    heading: msg("System"),
    entries: [
      pageEntry("/settings/connections", "/settings/access"),
      pageEntry(
        "/settings/maintenance",
        "/settings/diagnostics",
        "/settings/secrets",
        "/settings/labs",
      ),
      pageEntry("/settings/about", "/settings/open-source-licenses"),
    ],
  },
];

const SETTINGS_NAV_ENTRIES = SETTINGS_NAV_GROUPS.flatMap((group) => group.entries);

const SETTINGS_PARENTS: Readonly<Record<string, SettingsPath>> = {
  // Addresses that only redirect: each belongs to a page without being listed under it.
  "/settings/scheduled-tasks": "/settings/instructions",
  "/settings/diffs": "/settings/source-control",
  "/settings/connectors": "/settings/projects",
  "/settings/workflow": "/settings/projects",
  "/settings/integrations": "/settings/projects",
  "/settings/beta": "/settings/maintenance",
  "/settings/storage": "/settings/maintenance",
  ...Object.fromEntries(
    SETTINGS_NAV_ENTRIES.flatMap((entry) => entry.subPages.map((page) => [page, entry.to])),
  ),
};

export function activeSettingsNavEntry(pathname: string, anchor = "") {
  const path = pathname.replace(/\/+$/, "");
  const owner =
    path === "/settings/threads" &&
    (anchor === "default-permissions" || anchor === "response-streaming")
      ? "/settings/instructions"
      : (SETTINGS_PARENTS[path] ?? path);
  return (
    SETTINGS_NAV_ENTRIES.find((entry) => entry.to === owner || owner.startsWith(`${entry.to}/`)) ??
    null
  );
}

export function settingsPlace(pathname: string, anchor = "") {
  const entry = activeSettingsNavEntry(pathname, anchor);
  return entry ? SETTINGS_NAV_ENTRIES.indexOf(entry) : -1;
}

/** The page on screen. Usage limits and Sharing and access are views of their parent's address. */
export function settingsShownPage(pathname: string, view: unknown) {
  const path = pathname.replace(/\/+$/, "");
  if (view === "limits" && path === "/settings/providers") return "/settings/limits";
  if (view === "access" && path === "/settings/connections") return "/settings/access";
  return path;
}

/** The page a result is listed under: its own when that sits under an entry, else the entry. */
export function settingsResultPage(item: SettingsSearchItem): SettingsPath {
  const entry = activeSettingsNavEntry(item.to, item.targetId ?? item.id);
  return !entry || entry.subPages.includes(item.to) ? item.to : entry.to;
}

/** Matches per entry, its sub-pages included, and per sub-page. */
export function countSettingsNavResults(results: ReadonlyArray<SettingsSearchItem>) {
  const counts = new Map<SettingsPath, number>();
  for (const item of results) {
    const entry = activeSettingsNavEntry(item.to, item.targetId ?? item.id);
    if (!entry) continue;
    for (const page of new Set([entry.to, settingsResultPage(item)])) {
      counts.set(page, (counts.get(page) ?? 0) + 1);
    }
  }
  return counts;
}

/** The feature's own row on the Features page. */
export function featureSettingId<Key extends FeatureKey>(feature: Key) {
  return `feature-${feature}` as const;
}

const PAGE_FEATURES: ReadonlyMap<string, FeatureKey> = new Map([
  ["/settings/knowledge", "knowledge"],
  ["/settings/devices", "automations"],
  ["/settings/scheduled-tasks", "automations"],
]);

export function settingsItemFeature(item: SettingsSearchItem): FeatureKey | null {
  return item.feature ?? PAGE_FEATURES.get(item.to) ?? null;
}

/** The feature that must be on for the page, or for the setting `anchor` names on it, to show. */
export function settingsTargetFeature(pathname: string, anchor: string): FeatureKey | null {
  const path = pathname.replace(/\/+$/, "");
  // The Features page is where they are turned on, so it always shows.
  if (path === "/settings/features") return null;
  const pageFeature = PAGE_FEATURES.get(path);
  if (pageFeature) return pageFeature;
  const item = SEARCH_TARGETS.get(anchor.replace(/^#/, ""));
  return item?.to === path ? (item.feature ?? null) : null;
}

/** Whether navigation lists the page. The open page stays listed even when its feature is off. */
export function isSettingsPageListed(
  page: SettingsPath,
  features: FeatureSettings,
  shownPage: string,
) {
  const feature = PAGE_FEATURES.get(page);
  return feature === undefined || features[feature] || page === shownPage;
}

export function keybindingSearchAnchorId<Command extends KeybindingCommand>(command: Command) {
  return `keybinding-${command}` as const;
}

const unresolved = ((message) => message) as MessageResolver;

// In the order commands are declared, which puts the main one of a family (Toggle preview) first.
const KEYBINDING_SEARCH_ITEMS = STATIC_KEYBINDING_COMMANDS.map((command) => {
  const defaultKeys = DEFAULT_KEYBINDINGS.filter((binding) => binding.command === command).map(
    (binding) => binding.key,
  );
  return {
    id: keybindingSearchAnchorId(command),
    title: commandLabel(command, unresolved),
    to: "/settings/keybindings" as const,
    keybindingCommand: command,
    searchTerms: [command, ...defaultKeys, ...(defaultKeys.length === 0 ? ["unassigned"] : [])],
    secondary: true,
  };
});

export function sourceControlHostSettingsSearchId(kind: string) {
  return `source-control-host-${kind}` as const;
}

/** Each host's own settings: its accounts and token, or the fields of its settings form. */
function sourceControlHostSearchItems(
  definitions: ReadonlyArray<SourceControlDefinition>,
): ReadonlyArray<
  SettingsSearchItem & { readonly id: ReturnType<typeof sourceControlHostSettingsSearchId> }
> {
  return definitions.flatMap((definition) => {
    if (!definition.settings) return [];
    const names = [definition.label, ...(definition.searchKeywords ?? [])].join(" ");
    const { credentials } = definition;
    return [
      {
        id: sourceControlHostSettingsSearchId(definition.kind),
        title: credentials
          ? msg`${{ label: definition.label }} accounts and token`
          : msg`${{ label: definition.label }} credentials`,
        to: "/settings/source-control" as const,
        searchTerms: [
          credentials
            ? `${names} ${credentials.cliName} account login user host switch multiple accounts disable sign in token personal access token pat api key credential${credentials.accountRules ? " owner organization org work company per repository" : ""}`
            : `${names} ${Object.keys(definition.settings.fields).join(" ")} token credentials sign in`,
        ],
        environmentOnly: true,
        scope: "environment-defaults" as const,
      },
    ];
  });
}

/** For settings that apply to every host. */
const SOURCE_CONTROL_HOST_LABELS = sourceControlClients.definitions
  .map((definition) => definition.label)
  .join(" ");
const SOURCE_CONTROL_HOST_TERMS = sourceControlClients.definitions
  .flatMap((definition) => [definition.label, ...(definition.searchKeywords ?? [])])
  .join(" ");

type SettingOptions = Omit<SettingsSearchItem, "id" | "title" | "to" | "searchTerms">;

function isTermList(
  terms: string | Msg | ReadonlyArray<string | Msg>,
): terms is ReadonlyArray<string | Msg> {
  return Array.isArray(terms);
}

function settingsPage<Path extends SettingsPath>(to: Path, defaults?: SettingOptions) {
  return <Id extends string>(
    id: Id,
    title: string | Msg,
    terms?: string | Msg | ReadonlyArray<string | Msg>,
    options?: SettingOptions,
  ) =>
    ({
      id,
      title,
      to,
      ...(terms === undefined ? {} : { searchTerms: isTermList(terms) ? terms : [terms] }),
      ...defaults,
      ...options,
    }) as const;
}

const projectDefaults = { scope: "project-defaults" } as const;
const environmentDefaults = { scope: "environment-defaults" } as const;
const about = settingsPage("/settings/about");
const appearance = settingsPage("/settings/appearance");
const archive = settingsPage("/settings/archived");
const autoSettlement = settingsPage("/settings/threads", {
  requiresThreadAutoSettlement: true,
  scope: "project-defaults",
});
const browser = settingsPage("/settings/browser");
const captureOption = settingsPage("/settings/snap-shot", { targetId: "snap-shot-enabled" });
const chat = settingsPage("/settings/chat");
const cloudConnection = settingsPage("/settings/connections", {
  cloudOnly: true,
  targetId: "connections-environment",
});
const connections = settingsPage("/settings/connections");
const devices = settingsPage("/settings/devices");
const diagnosticDetail = settingsPage("/settings/diagnostics", { secondary: true });
const diagnostics = settingsPage("/settings/diagnostics");
const diff = settingsPage("/settings/source-control", { scope: null });
const environmentMaintenance = settingsPage("/settings/maintenance", environmentDefaults);
const features = settingsPage("/settings/features");
const general = settingsPage("/settings/general");
const hostSetting = settingsPage("/settings/source-control", { environmentOnly: true });
const hostWritingSetting = settingsPage("/settings/source-control", {
  environmentOnly: true,
  scope: "project-defaults",
});
const instructions = settingsPage("/settings/instructions");
const knowledge = settingsPage("/settings/knowledge");
const keybindings = settingsPage("/settings/keybindings");
const lab = settingsPage("/settings/labs", environmentDefaults);
const limits = settingsPage("/settings/limits");
const maintenance = settingsPage("/settings/maintenance");
const projectInstructions = settingsPage("/settings/instructions", projectDefaults);
const projects = settingsPage("/settings/projects");
const providers = settingsPage("/settings/providers");
const scheduledTasks = settingsPage("/settings/scheduled-tasks");
const secrets = settingsPage("/settings/secrets", { secretProvidersOnly: true });
const snapShot = settingsPage("/settings/snap-shot");
const sourceControl = settingsPage("/settings/source-control");
const threads = settingsPage("/settings/threads");
const tools = settingsPage("/settings/tools");
const voice = settingsPage("/settings/voice");
const workspace = settingsPage("/settings/projects", projectDefaults);
const worktree = settingsPage("/settings/worktrees", projectDefaults);

export const SETTINGS_SEARCH_ITEMS = [
  features(
    featureSettingId("design"),
    FEATURE_OPTIONS.design.label,
    msg("design mode visual canvas pins prototypes mockups sketches wireframes start focused"),
    { feature: "design" },
  ),
  features(
    featureSettingId("swarm"),
    FEATURE_OPTIONS.swarm.label,
    msg("swarm specs multi-agent parallel workers headroom tickets capacity start focused"),
    { feature: "swarm" },
  ),
  features(
    featureSettingId("knowledge"),
    FEATURE_OPTIONS.knowledge.label,
    msg("knowledge vaults notes pins obsidian markdown wiki memory start focused"),
    { feature: "knowledge" },
  ),
  features(
    featureSettingId("roles"),
    FEATURE_OPTIONS.roles.label,
    msg("agent team roles roster specialists teammates personas handoffs start focused"),
    { feature: "roles" },
  ),
  features(
    featureSettingId("studioRoom"),
    FEATURE_OPTIONS.studioRoom.label,
    msg("studio room group chat team chat workstations focus chat start focused"),
    { feature: "studioRoom" },
  ),
  features(
    featureSettingId("workflows"),
    FEATURE_OPTIONS.workflows.label,
    msg("workflows releases production pipelines deployments deploys start focused"),
    { feature: "workflows" },
  ),
  features(
    featureSettingId("automations"),
    FEATURE_OPTIONS.automations.label,
    msg("automations schedules webhooks recurring cron devices simulators emulators start focused"),
    { feature: "automations" },
  ),
  knowledge(
    "knowledge-vaults",
    msg("Knowledge vaults"),
    msg("Obsidian Markdown folders project mapping pinned notes capture policy budget"),
  ),
  about(
    "release-history",
    msg("Release history"),
    msg("versions changelog recent highlights timeline build"),
  ),
  maintenance(
    "privacy",
    msg("Privacy controls"),
    msg("privacy and data telemetry provider permissions"),
  ),
  maintenance(
    "diagnostics-section",
    msg("Troubleshoot"),
    msg("diagnostics health slow app failed operation disconnected machine"),
  ),
  maintenance(
    "telemetry",
    msg("Telemetry"),
    msg("privacy analytics usage data tracking opt out diagnostics crash reports off minimal full"),
    { telemetryOnly: true },
  ),
  maintenance("storage", msg("Maintenance and storage"), msg("cleanup logs database captures")),
  maintenance("experimental-features", msg("Experimental features"), msg("labs beta")),
  tools(
    "tools-mcp",
    msg("Tools & MCP"),
    msg("integrations gallery servers connections permissions model context protocol"),
  ),
  tools("mcp-servers", msg("MCP servers"), [
    msg("tools mcp server add edit remove sign in sign out oauth gateway connector token revoke"),
    msg("import mcp servers claude codex grok cursor kiro antigravity config found in your agents"),
  ]),
  tools(
    "tools-defaults",
    msg("Tool defaults"),
    msg("mcp servers skills new sessions hide switch off project"),
  ),
  instructions(
    "agent-profiles",
    msg("Agent profiles"),
    msg("reusable profiles instructions context defaults overrides inheritance"),
  ),
  instructions(
    "agent-behavior",
    msg("Agent behavior"),
    msg("agent profile behavior response defaults"),
  ),
  instructions("agent-delegation", msg("Agent delegation"), msg("subagents delegate workers")),
  instructions(
    "resource-management",
    msg("Resource management"),
    msg("headroom memory cpu ram limit parallel agents builds tests heavy jobs waiting swarm"),
    { ...environmentDefaults, feature: "swarm" },
  ),
  projectInstructions(
    "auto-collaborate",
    msg("Auto-collaborate"),
    msg("agent team roles handoffs automatic approve ask me team chat studio room"),
    { autoCollaborateOnly: true, feature: "roles" },
  ),
  workspace(
    "workspace-layout",
    msg("Workspace layout"),
    msg("customize layout panes position sizes reset arrangements"),
  ),
  workspace(
    "workspace-worktrees",
    msg("Workspace worktrees"),
    msg("start points branch names cleanup location project actions"),
  ),
  workspace(
    "workspace-preview",
    msg("Workspace Preview"),
    msg("browser capture snapshots recording settings"),
  ),
  workspace(
    "workspace-terminal",
    msg("Workspace terminal"),
    msg("shell terminal defaults scripts"),
  ),
  general(
    "app-updates",
    msg("App updates"),
    msg("about check for updates download install upgrade release preferences"),
  ),
  worktree(
    "storage-worktree-keep-when",
    msg("Keep worktrees with local changes"),
    msg(
      "any local files uncommitted changes edited tracked files ignored env build output cleanup",
    ),
    { targetId: "storage-worktrees" },
  ),
  environmentMaintenance(
    "storage-delete-now",
    msg("Delete now"),
    msg("storage cleanup run now results report removed kept failed last run"),
  ),
  worktree("storage-worktrees", msg("Worktree cleanup"), [
    msg("Automatic worktree cleanup"),
    msg("Delete worktrees with deleted threads"),
    msg("Delete merged worktrees"),
    msg("Delete inactive worktrees"),
    msg("Delete settled worktrees"),
    msg("Delete unchanged worktrees"),
    msg(
      "disk storage cleanup automatic delete deleted archived conversations threads old inactive merged settled unchanged worktrees retention days limit per project count model comparison inherit off custom",
    ),
  ]),
  worktree(
    "storage-worktrees-location",
    msg("Worktree location"),
    [
      msg({ context: "settings section about creating worktrees" })`Creation`,
      msg("worktree location folder directory path drive external disk"),
    ],
    environmentDefaults,
  ),
  environmentMaintenance(
    "storage-artifacts",
    msg("Artifacts and logs"),
    msg(
      "disk storage delete old browser artifacts screenshots preview captures versions limit rotated logs cleanup retention",
    ),
  ),
  threads(
    "project-defaults",
    msg("Project defaults and overrides"),
    msg("model workspace environments projects inheritance checkout"),
    projectDefaults,
  ),
  projects("project-overview", msg("Project overview"), [
    msg("Pin"),
    msg("Pinned projects come first in project pickers."),
    msg("name icon emoji image checkout remove delete"),
  ]),
  projects(
    "project-import",
    msg("Import projects and conversations"),
    msg("import projects and their threads scan history folders codex claude agents welcome setup"),
    { scope: "environment-defaults", environmentOnly: true },
  ),
  threads(
    "default-model",
    msg("Default model"),
    msg("new thread project provider reasoning effort"),
    projectDefaults,
  ),
  threads(
    "fallback-model",
    msg("Fallback model"),
    msg("fallback agent provider out of usage new threads"),
    { scope: "environment-defaults", environmentOnly: true },
  ),
  projectInstructions(
    "default-permissions",
    msg("Permissions"),
    msg("new thread default runtime mode supervised approvals auto accept edits full access"),
  ),
  appearance("color-scheme", msg("Color scheme"), msg("appearance light dark system mode")),
  appearance("theme", msg("Themes"), [
    msg("Colors & themes"),
    msg("appearance colors palette custom import"),
  ]),
  // Prefixed because the slider control already owns the `appearance-contrast` id.
  appearance("setting-appearance-contrast", msg("Contrast"), msg("colors borders interface")),
  // Prefixed because the slider control already owns the `glass-opacity` id.
  appearance(
    "setting-glass-opacity",
    msg("Glass opacity"),
    msg("transparent transparency solid menus dialogs composer"),
  ),
  diff(
    "diff-color-scheme",
    msg("Diff colors"),
    msg("red green blue orange additions deletions changes counts palette colorblind"),
  ),
  appearance(
    "project-illustrations",
    msg("Draw project illustrations automatically"),
    msg("sidebar artwork postcard cover picture"),
  ),
  appearance(
    "project-illustration-model",
    msg("Illustration model"),
    msg("sidebar artwork provider current agent"),
  ),
  appearance(
    "chat-width",
    msg("Chat width"),
    msg("wide full width column layout messages composer monitor"),
  ),
  appearance(
    "html-preview-width",
    msg("HTML preview width"),
    msg("wide full width inline page render chart dashboard artifact centered"),
  ),
  appearance(
    "thread-details-items",
    msg("Conversation details"),
    msg(
      "customize show hide panel card environment editor scripts branch pull request git actions commit push changes servers automations lineage usage limits 5 hour weekly quota tokens context window",
    ),
  ),
  appearance(
    "sidebar-row-layout",
    msg("Sidebar conversation rows"),
    msg(
      "customize layout sidebar thread row card line branch worktree environment machine project pull request issues terminals agents hide move",
    ),
  ),
  appearance(
    "effort-display",
    msg("Effort display"),
    msg("reasoning effort thinking bars graph word label level composer"),
  ),
  appearance(
    "math-rendering",
    msg("Render math"),
    msg("latex tex katex equations formulas markdown"),
  ),
  appearance("panel-animations", msg("Panel animations")),
  appearance(
    "environment-identification",
    msg("Environment identification"),
    msg("dev nightly latest channel artwork pill label hide none"),
  ),
  appearance(
    "interface-density",
    msg("Density"),
    msg("compact balanced spacious comfortable presets spacing scale size zoom bigger larger"),
  ),
  appearance("interface-font", msg("Interface font"), msg("typography family size system sans")),
  appearance("prompt-font", msg("Prompt font"), msg("typography family size composer input")),
  appearance(
    "code-font",
    msg("Code font"),
    msg("typography family size monospace code blocks diffs file previews"),
  ),
  appearance("terminal-font", msg("Terminal font"), msg("typography family size monospace output")),
  appearance(
    "separate-fonts",
    msg("Separate fonts"),
    msg("typography advanced prompt code terminal font family size individually"),
  ),
  appearance(
    "font-smoothing",
    msg("Font smoothing"),
    msg("typography text grayscale anti aliasing macos thin"),
    { macOnly: true },
  ),
  appearance("word-wrap", msg("Word wrap"), msg("long lines code blocks diffs file previews")),
  appearance("composer-context", msg("Composer context")),
  appearance(
    "shared-panel-width",
    msg("Shared panel width"),
    msg("right side panel diff changes browser resize size every all threads conversations"),
  ),
  general(
    "reopen-last-workspace",
    msg("Reopen last workspace on startup"),
    msg(
      "startup launch reopen resume return last workspace conversation thread draft project open fresh home",
    ),
  ),
  general(
    "project-grouping",
    msg("Combine matching projects"),
    msg("combine matching repositories environments sidebar"),
  ),
  general(
    "navigation-entries",
    msg("Navigation entries"),
    msg("hide show sidebar tabs rail pull requests issues workflows usage"),
  ),
  general(
    "project-order",
    msg("Project order"),
    msg("sort projects sidebar manual created recent"),
  ),
  threads(
    "snooze-options",
    msg("Snooze options"),
    msg("snooze presets times later tonight tomorrow next week remind"),
    { environmentOnly: true, scope: "environment-defaults" },
  ),
  limits(
    "snooze-limited-threads",
    msg("Snooze until limits reset"),
    msg("usage quota rate limit reset wake recover continue"),
  ),
  limits(
    "auto-resume-limited-threads",
    msg("Resume after usage limits"),
    msg("usage quota rate limit reset recover continue"),
  ),
  limits(
    "usage-limits-show-used",
    msg("Show usage consumed"),
    msg("usage limits bars direction fill used remaining quota percent"),
  ),
  limits(
    "auto-resume-quota-guard",
    msg("Auto-resume quota guard"),
    msg("usage quota guard percent window fresh resume limit"),
  ),
  general(
    "working-shelf",
    msg("Working section"),
    msg("hide fold running monitoring threads inbox sidebar shelf"),
  ),
  general(
    "boring-sidebar",
    msg("Group conversations by project"),
    msg("folders project tree hierarchy inbox boring classic sidebar"),
  ),
  // Shown inside the folders row only while it is on, so search lands on the parent.
  general(
    "boring-sidebar-multiline",
    msg("Two-line folder rows"),
    msg("boring sidebar folder rows multiline branch pull request details"),
    { targetId: "boring-sidebar" },
  ),
  lab(
    "thread-groups",
    msg("Conversation groups"),
    msg(
      "beta group related threads sidebar machines add to group move to group organize by topic projects forks subagents",
    ),
  ),
  lab(
    "thread-group-tint",
    msg("Group color background"),
    msg("beta thread group tint colour background highlight sidebar"),
    { scope: null },
  ),
  lab(
    "broadcast-mode",
    msg("Broadcast mode"),
    msg("streaming screen sharing privacy secrets hide mask sensitive details email ip address"),
    { scope: null },
  ),
  lab(
    "thread-popout-windows",
    msg("Conversation pop-out windows"),
    msg("beta popout pop out detach floating standalone thread window"),
    { desktopOnly: true, scope: null },
  ),
  chat(
    "open-threads-at-last-user-message",
    msg("Open conversations at your last message"),
    msg("thread opening scroll position anchor jump bottom end last message reply start reading"),
  ),
  chat(
    "tool-call-visibility",
    msg("Tool calls in chat"),
    msg(
      "hide tool calls commands edits searches work log activity quiet chat zen final answers only",
    ),
  ),
  chat(
    "screen-reader-announcements",
    msg("Screen reader announcements"),
    msg(
      "accessibility a11y screen reader nvda jaws voiceover orca narrator speech announce read aloud messages activity steps",
    ),
  ),
  chat(
    "screen-reader-window-title",
    msg("Screen reader window title"),
    msg(
      "accessibility a11y screen reader nvda jaws voiceover orca narrator window title tab title alt tab taskbar thread status order working approval",
    ),
  ),
  lab(
    "guest-links",
    msg("Guest links"),
    msg("beta share guest invite link teammate watch t3 connect tunnel"),
    { cloudOnly: true },
  ),
  lab(
    "workflows-beta",
    msg("Workflows"),
    msg("beta workflow durable runs automation steps schedule webhook folder"),
    { feature: "workflows" },
  ),
  lab(
    "workflow-skipped-runs",
    msg("Skipped runs kept"),
    msg("workflow history retention delete old skipped runs webhook"),
    // Shown only while workflows are on, so search lands on the switch that turns them on.
    { targetId: "workflows-beta", feature: "workflows" },
  ),
  lab(
    "background-compaction-beta",
    msg("Background compaction"),
    msg("beta compact compaction context window summarize pause codex claude pi opencode"),
  ),
  lab(
    "mcp-gateway-beta",
    msg("MCP gateway"),
    msg("beta mcp server gateway sign in oauth token claude codex connector proxy"),
  ),
  lab(
    "simlock-hosts",
    msg("Simlock device hosts (alpha)"),
    msg("beta alpha simlock callstack simulator emulator ios android pool lease gateway"),
  ),
  lab(
    "worktree-fast-checkout",
    msg("Fast worktree checkout"),
    msg("beta fast worktree checkout clone apfs copy-on-write cache macos speed"),
    { fastWorktreeCheckoutOnly: true, scope: "environment" },
  ),
  lab(
    "delete-old-tool-calls",
    msg("Delete old tool calls"),
    msg("beta database size disk storage cleanup retention tool output reasoning"),
    { deleteOldToolCallsOnly: true },
  ),
  environmentMaintenance(
    "agent-feedback",
    msg("Agent feedback"),
    msg("report bug problem t3 team send feedback agents tools automatic when i ask"),
    { agentFeedbackOnly: true },
  ),
  voice(
    "voice-transcription-destination",
    msg("Transcribe with"),
    msg(
      "send microphone audio dictation destination speech voice stt transcription environment machine consent privacy cloud OpenAI Grok OpenRouter Apple Speech mac",
    ),
  ),
  voice("read-aloud", msg("Read aloud"), [
    msg("tts text to speech speak read aloud Grok OpenRouter ElevenLabs voice playback"),
    msg("Speech provider"),
    msg("Models"),
    msg({ context: "text-to-speech model setting" })`Model`,
    msg("Speed"),
    msg("Skip code blocks"),
    msg({ context: "noun, a sample of the voice" })`Preview`,
    msg("Word timing"),
  ]),
  voice(
    "voice-microphone",
    msg("Microphone"),
    msg("mic input audio device order priority preferred"),
  ),
  voice(
    "dictation-shortcut-mode",
    msg("Dictation shortcut"),
    msg("speech voice keyboard hotkey hold toggle auto"),
  ),
  voice(
    "speech-language",
    msg("Transcription language"),
    msg("speech voice translate english auto detect"),
  ),
  voice(
    "speech-dictionary",
    msg("Your dictionary"),
    msg("speech voice transcription vocabulary names glossary alias"),
  ),
  voice(
    "speech-project-dictionary",
    msg("Shared dictionary"),
    msg("speech voice transcription vocabulary shared dictionary team environment glossary"),
    projectDefaults,
  ),
  voice(
    "speech-post-processing-model",
    msg("Cleanup model"),
    msg("speech voice transcript cleanup provider model post-processing"),
    { scope: "environment" },
  ),
  voice(
    "speech-correction-word",
    msg("Correction cue"),
    msg("speech voice cleanup sorry scratch that fix mistake"),
  ),
  voice(
    "speech-silence-filtering",
    msg("Silence filtering"),
    msg("voice speech vad silero pauses noise"),
  ),
  voice(
    "remove-filler-words",
    msg("Remove filler words"),
    msg("voice speech transcription hesitation um uh cleanup"),
  ),
  voice("speech-post-processing", msg("Clean up transcripts"), [
    msg("Cleanup"),
    msg("speech transcription polish clean provider prompt post-processing"),
  ]),
  voice(
    "voice-raw-audio",
    msg("Raw audio"),
    msg("Attach a recording instead of transcribing it when the model supports audio."),
  ),
  voice(
    "speech-models",
    msg("Transcription models"),
    msg(
      "speech voice stt download whisper parakeet canary moonshine accuracy speed benchmark languages",
    ),
  ),
  voice(
    "speech-hardware",
    msg("Transcription hardware"),
    msg("speech voice stt advanced gpu cpu acceleration memory unload idle"),
  ),
  voice(
    "speech-streaming",
    msg("Streaming transcription"),
    msg("speech voice stt advanced native live preview batch after stopping slow lag"),
  ),
  voice(
    "microphone-test",
    msg("Test microphone"),
    msg("test mic audio playback loopback record input level"),
  ),
  voice(
    "transcription-test",
    msg("Test model"),
    msg("test voice speech model transcription recognition"),
  ),
  autoSettlement(
    "auto-settle-inactive-threads",
    msg("Auto-settle inactive conversations"),
    msg("sidebar inactivity days no activity automatically"),
  ),
  instructions(
    "compact-idle-threads",
    msg("Compact idle conversations"),
    msg("claude context compaction idle cache tokens usage summary resume"),
    environmentDefaults,
  ),
  autoSettlement(
    "keep-threads-with-pull-requests",
    msg("Keep conversations with a pull request"),
    msg("pull request inactivity auto-settle sidebar"),
    { targetId: "auto-settle-inactive-threads" },
  ),
  autoSettlement(
    "days-before-auto-settle",
    msg("Days of inactivity before auto-settle"),
    msg("thread timeout activity sidebar"),
    { targetId: "auto-settle-inactive-threads" },
  ),
  general(
    "thread-notifications",
    msg("Conversation notifications"),
    msg("notification sound alert completion input approval desktop"),
  ),
  general(
    "notifications-only-when-needed",
    msg("Only when a conversation needs you"),
    msg("notification sound quiet completion finished approval input failure thread"),
  ),
  general(
    "in-app-notifications",
    msg("In-app notifications"),
    msg("notification toast popup completion input approval failure"),
  ),
  general(
    "host-request-notifications",
    msg("T3 Connect join requests"),
    [msg("Notifications"), msg("Add machine")],
    { desktopOnly: true, cloudOnly: true },
  ),
  general(
    "phone-alerts",
    msg("Alerts when the app is closed"),
    msg("phone push android iphone alerts notification mobile background test"),
    { webPushOnly: true },
  ),
  general("language", msg("Language"), msg("English")),
  general(
    "time-format",
    msg("Time format"),
    msg("timestamp clock locale system browser os 12 hour 24 hour"),
  ),
  projectInstructions(
    "response-streaming",
    msg("Response streaming"),
    msg("output token paragraph buffered wait turn legacy"),
  ),
  diff(
    "hide-whitespace-changes",
    msg("Hide whitespace changes"),
    msg("diff ignore spaces edits default"),
  ),
  diff(
    "default-diff-file-state",
    msg("Files in a diff"),
    msg("collapsed expanded collapse expand files pull request pr code tab"),
  ),
  diff("diff-layout", msg("Diff layout"), msg("stacked split side by side unified inline view")),
  diff(
    "proactive-panels",
    msg("Open subagents, changes and pull requests automatically"),
    msg(
      "proactive automatically open subagents agents diff pull request pr right panel agent completion",
    ),
  ),
  chat(
    "skills-in-slash-menu",
    msg("Show skills in slash menu"),
    msg("command menu dollar $ slash /"),
  ),
  chat(
    "composer-rich-text",
    msg("Rich text composer"),
    msg("composer rich text tiptap bold italic markdown styled wysiwyg"),
  ),
  chat(
    "send-shortcut",
    msg("Send shortcut"),
    msg("enter return command ctrl multiline prompt new line composer"),
  ),
  chat(
    "resize-image-attachments",
    msg("Resize image attachments"),
    msg("downscale scale 2000px original full resolution photo screenshot upload composer"),
  ),
  chat("follow-up-behavior", msg("Follow-up behavior"), [
    msg("Follow-ups"),
    msg("queue steer running turn send default behavior composer"),
  ]),
  chat(
    "side-thread-open-target",
    msg("Open subagents and side chats in"),
    msg(
      "subagent side chat linked thread conversation click right panel side panel main view command ctrl middle click",
    ),
  ),
  environmentMaintenance(
    "provider-update-checks",
    msg("Provider update checks"),
    msg(
      "installed cli versions newer available codex claude cursor grok fx kiro opencode deepseek harness zcode z.ai",
    ),
  ),
  maintenance(
    "continue-threads-after-server-update",
    msg("Continue conversations after restarts"),
    msg(
      "resume running active interrupted work restart reboot machine crash desktop update automatically",
    ),
    projectDefaults,
  ),
  environmentMaintenance(
    "keep-awake-while-agents-work",
    msg("Keep awake while agents work"),
    msg("caffeinate sleep prevent stay awake power laptop lid inhibit"),
  ),
  environmentMaintenance(
    "background-activity",
    msg("Background activity"),
    msg(
      "balanced performance battery saver advanced git fetch provider health refresh host power monitor idle policy",
    ),
  ),
  threads(
    "new-threads",
    msg("New conversations"),
    msg("default workspace mode draft local worktree"),
    projectDefaults,
  ),
  worktree("worktree-submodules", msg("Submodules"), [
    msg({ context: "settings section about creating worktrees" })`Creation`,
    msg("git submodule init recursive top-level none worktree t3.json"),
  ]),
  worktree("start-from-origin", msg("Start from remote"), [
    msg({ context: "settings section about creating worktrees" })`Creation`,
    msg("new worktrees start remote origin latest fetched branch local"),
  ]),
  threads(
    "prompt-suggestions",
    msg("Suggest next prompt"),
    msg("tab complete autocomplete completion predict next prompt message claude codex ghost text"),
    environmentDefaults,
  ),
  threads(
    "add-project-starts-in",
    msg("Add project starts in"),
    [msg("New projects"), msg("base directory folder browser path home")],
    environmentDefaults,
  ),
  threads(
    "ghq-clone-layout",
    msg("Clone into host folders"),
    [msg("New projects"), msg("ghq clone destination host owner repository root layout")],
    environmentDefaults,
  ),
  general("unpin-confirmation", msg("Unpin confirmation"), [
    msg("Confirmations"),
    msg("ask before thread pinned section"),
  ]),
  general("archive-confirmation", msg("Archive confirmation"), [
    msg("Confirmations"),
    msg("ask before thread second click inline action"),
  ]),
  general("delete-confirmation", msg("Delete confirmation"), [
    msg("Confirmations"),
    msg("ask before thread chat history"),
  ]),
  general("terminal-close-confirmation", msg("Terminal close confirmation"), [
    msg("Confirmations"),
    "ask before delete stop process shell console history",
  ]),
  general(
    "quit-confirmation",
    msg("Quit shortcut"),
    [
      msg("Confirmations"),
      msg("confirmation desktop app exit direct hold double click press twice"),
    ],
    { desktopOnly: true },
  ),
  projectInstructions(
    "text-generation-model",
    msg("Text generation model"),
    msg("generated thread titles source control content default provider"),
  ),
  projectInstructions(
    "thread-title-instructions",
    msg("Title instructions"),
    msg("generated thread titles prompt custom style naming rename regenerate"),
  ),
  about(
    "app-version",
    msg("Version"),
    msg("about check for updates download install upgrade release"),
  ),
  general(
    "update-track",
    msg("Update track"),
    msg("release channel stable latest nightly prerelease"),
    { releaseChannelOnly: true },
  ),
  general("cli-command", msg("t3 command"), msg("cli terminal shell path install command line"), {
    desktopOnly: true,
    releaseChannelOnly: true,
  }),
  about(
    "welcome-page",
    msg("Welcome page"),
    msg(
      "onboarding setup first run getting started agents import projects Windows installer review update roll back rollback",
    ),
    { primaryEnvironmentOnly: true },
  ),
  about(
    "privacy-policy",
    msg("Privacy and data"),
    msg("telemetry analytics usage data tracking legal opt out"),
  ),
  diagnosticDetail(
    "diagnostics-processes",
    msg("Processes"),
    msg("server running cpu memory stop force stop"),
  ),
  diagnosticDetail(
    "diagnostics-process-tree",
    msg("Process tree"),
    msg("child processes pid command live"),
  ),
  diagnosticDetail(
    "diagnostics-host",
    msg("Machine and monitor"),
    msg("host computer cpu cores memory resource monitor"),
  ),
  diagnosticDetail(
    "diagnostics-resources",
    msg("Resource use over time"),
    msg("history timeline cpu memory chart busiest"),
  ),
  diagnosticDetail(
    "diagnostics-server-history",
    msg("Server process history"),
    msg("server cpu memory samples chart"),
  ),
  diagnosticDetail(
    "diagnostics-application-io",
    msg("Reads and writes by operation"),
    msg("instrumented i/o disk bytes"),
  ),
  diagnosticDetail(
    "diagnostics-failures",
    msg("Failures and slow operations"),
    msg("errors traces spans latency slow"),
  ),
  diagnosticDetail(
    "diagnostics-span-names",
    msg("Operation names"),
    msg("span names traces count"),
  ),
  diagnosticDetail("diagnostics-logs", msg("Logs"), msg("open logs folder files path")),
  diagnosticDetail(
    "diagnostics-span-logs",
    msg("Warnings and errors"),
    msg("span logs trace messages"),
  ),
  diagnostics(
    "telemetry-export",
    msg("OpenTelemetry export"),
    msg("OTel OTLP telemetry export endpoints logs traces metrics Grafana"),
    { targetId: "telemetry-export", scope: "environment" },
  ),
  diagnostics(
    "diagnostics",
    msg("Diagnostics"),
    [
      msg("logs traces processes resource history failures spans cpu memory"),
      msg("Live Processes"),
      msg("Latest Failures"),
      msg("Most Common Failures"),
      msg("Slowest Spans"),
      msg("Top Span Names"),
      msg("Resource monitor"),
      msg("Host & collection"),
      msg("Resource timeline"),
      msg("Live process tree"),
      msg("Instrumented application I/O"),
    ],
    { targetId: "diagnostics-health" },
  ),
  about("open-source-licenses", msg("Open source licenses"), [
    msg("Legal"),
    msg("Third-party notices"),
  ]),
  keybindings(
    "keybindings",
    msg("Keyboard shortcuts"),
    msg("keyboard shortcuts hotkeys commands bindings json"),
  ),
  ...KEYBINDING_SEARCH_ITEMS,
  snapShot("snap-shot-enabled", msg("Use SnapShots"), msg("window capture screenshot")),
  captureOption(
    "snap-shot-accessibility",
    msg("Include app text"),
    msg("capture accessibility data text UI structure elements privacy omit agent context"),
  ),
  captureOption("snap-shot-shortcut", msg("Capture shortcut")),
  captureOption("snap-shot-sound", msg("Capture sound")),
  captureOption("snap-shot-flash", msg("Capture flash")),
  captureOption("snap-shot-animations", msg("Capture animations")),
  providers("providers", msg("Providers"), [
    msg("ChatGPT account"),
    msg(
      "agents cli codex claude cursor grok fx kiro opencode antigravity google deepseek harness zcode z.ai glm coding plan what works limited sign in sign out install subscription instances authentication api key models configuration binary path config directory codex_home shadow home endpoint arguments environment variables display name accent color custom favorite hidden auto compact native sessions import resume",
    ),
  ]),
  limits(
    "usage-providers",
    msg("Usage providers"),
    msg(
      "usage sources CLIProxyAPI CLI proxy hub quota subscription limits management key add remove HTTP source endpoint",
    ),
    { providerSettingsOnly: true },
  ),
  providers(
    "text-generators",
    msg("Text generators"),
    msg(
      "model api api key openai openrouter anthropic ollama lm studio custom endpoint base url conversation thread titles commit messages",
    ),
    { providerSettingsOnly: true, textGeneratorsOnly: true },
  ),
  providers(
    "provider-auto-update",
    msg("Automatically update provider CLIs"),
    msg("agent cli install newer version upgrade update"),
    { providerSettingsOnly: true },
  ),
  providers(
    "provider-health-check-interval",
    msg("Health check interval"),
    msg("refresh availability versions auth state models background probes seconds off"),
    { providerSettingsOnly: true },
  ),
  scheduledTasks("scheduled-tasks", msg("Scheduled tasks")),
  browser(
    "agent-browser-access",
    msg("Agent browser access"),
    msg("allow disable enable open drive preview tools sessions project override"),
    projectDefaults,
  ),
  devices(
    "device-sources",
    msg("Device sources"),
    msg(
      "device hosts ssh remote mac mini identity key connection eas expo cloud simlock pool gateway local simulators",
    ),
  ),
  devices(
    "agent-device-access",
    msg("Agents can use devices"),
    msg("allow simulator emulator ios android drive tools sessions"),
    { targetId: "devices" },
  ),
  devices(
    "device-hub",
    msg("Use devices"),
    msg("device hub simulator emulator ios android install start version"),
    { targetId: "devices" },
  ),
  devices(
    "device-platform-support",
    msg("Local simulators"),
    msg("simulator support xcode android studio sdk avd runtime"),
    { targetId: "device-sources" },
  ),
  browser("browser-profiles", msg("Browser profiles"), msg("Browsing"), { targetId: "browser" }),
  browser("browser-default-profile", msg("Default browser profile"), undefined, {
    targetId: "browser-profiles",
  }),
  browser(
    "browser-open-ready-site",
    msg("Open preview when a site is ready"),
    msg("automatically show completed website finished work start dev server"),
    projectDefaults,
  ),
  browser(
    "browser-preview-position",
    msg("Preview position"),
    msg("open website beside chat expanded split screen maximize"),
  ),
  browser(
    "browser-default-viewport",
    msg("Default browser viewport"),
    msg("preview size width height device desktop mobile rotate"),
  ),
  browser(
    "browser-default-zoom",
    msg("Default browser zoom"),
    msg("preview page scale tabs percent"),
  ),
  browser(
    "browser-default-appearance",
    msg("Default browser appearance"),
    msg("preview color scheme light dark system os"),
  ),
  browser("browser-recording-frame-rate", msg("Browser recording frame rate")),
  browser(
    "browser-recording-key-presses",
    msg("Show key presses in recordings"),
    msg("browser preview keyboard shortcuts keystrokes overlay capture"),
  ),
  browser(
    "browser-recording-mouse-presses",
    msg("Show mouse presses in recordings"),
    msg("browser preview clicks buttons drag overlay capture"),
  ),
  browser(
    "browser-link-target",
    msg("Open links in"),
    msg("links default browser in-app browser external open"),
  ),
  browser(
    "browser-search-engine",
    msg("Search engine"),
    msg("address bar duckduckgo google bing brave kagi ecosia custom url"),
  ),
  diff(
    "pull-request-links-open-in-app",
    msg("Open pull requests in codeQomposer"),
    `pr commit links ${SOURCE_CONTROL_HOST_LABELS} browser external click default pull request view panel`,
  ),
  browser(
    "browser-auto-show-floating-preview",
    msg("Auto-show floating preview"),
    msg("agent opens browser device simulator pop into view hide"),
  ),
  sourceControl(
    "automatic-pull",
    msg("Automatically pull"),
    msg("auto pull default branch current checkout fast forward upstream"),
    projectDefaults,
  ),
  sourceControl(
    "remove-agent-credits-on-merge",
    msg("Remove agent credits when merging"),
    `pull request ${SOURCE_CONTROL_HOST_LABELS} squash co-authored-by attribution claude codex generated`,
    projectDefaults,
  ),
  sourceControl(
    "pull-request-merge-method",
    msg("Default merge method"),
    msg("pull request merge squash rebase last selected"),
    projectDefaults,
  ),
  sourceControl(
    "issue-trackers",
    msg("Issue trackers"),
    msg("linear jira issues tracker team api key connect bind project account workspace"),
    environmentDefaults,
  ),
  sourceControl(
    "source-control",
    msg("Source control"),
    [
      msg("Version Control"),
      msg("Server environment"),
      `version control git ${SOURCE_CONTROL_HOST_TERMS} hosting integrations credentials scan server environment`,
    ],
    environmentDefaults,
  ),
  environmentMaintenance(
    "git-fetch-interval",
    msg("Git fetch interval"),
    msg("automatic remote branch refresh background credentials security keys seconds off"),
    { environmentOnly: true },
  ),
  worktree(
    "worktree-branch-naming",
    msg("Worktree branch naming"),
    [
      msg("Branches"),
      msg("static semantic prefix custom prompt instructions feat fix refactor chore"),
      msg("naming local ai-assisted conversation title"),
    ],
    { environmentOnly: true },
  ),
  ...sourceControlHostSearchItems(sourceControlClients.definitions),
  hostWritingSetting("source-control-writing-style", msg("Commit and pull request writing"), [
    msg("Commits & pull requests"),
    msg(
      "repository conventions conventional commits custom instructions commit messages change pr pull request merge request titles descriptions body style prompt write my own",
    ),
  ]),
  hostWritingSetting("follow-change-request-templates", msg("Follow pull request templates"), [
    msg("Commits & pull requests"),
    msg("repository pr pull request merge request change request description structure"),
  ]),
  hostWritingSetting("source-control-writer-model", msg("Source control writer model"), [
    msg("Commits & pull requests"),
    msg("override generated commit change request pr titles descriptions branch bookmark"),
  ]),
  hostSetting("review-guides", msg("Review guides (beta)"), [
    msg("Commits & pull requests"),
    msg("pull request pr guided review guide tour beta experimental"),
  ]),
  // Hidden until review guides are on, so a search lands on the switch that shows it.
  hostSetting(
    "review-guide-model",
    msg("Review guide model"),
    msg("pull request pr guided review guide brief maintainer"),
    { targetId: "review-guides", scope: "project-defaults" },
  ),
  hostSetting(
    "review-guide-instructions",
    msg("Review guide instructions"),
    msg("pull request pr guided review guide preferences taste prompt custom"),
    { targetId: "review-guides", scope: "project-defaults" },
  ),
  projects(
    "project-actions",
    msg("Actions"),
    msg("commands scripts setup run dev server checkout worktree t3.json import"),
    projectDefaults,
  ),
  projects(
    "project-repositories",
    msg("Repositories"),
    msg("tracked folders multi repo workspace code-workspace rescan add folder"),
  ),
  connections(
    "environment-icon",
    msg("Environment icon"),
    msg("machine glyph sidebar mac mini studio laptop desktop server cloud vm"),
    { targetId: "connections-environment" },
  ),
  connections(
    "local-environment",
    msg("Local environment"),
    msg("turn off on disable enable local server agents remote only restart"),
    { desktopOnly: true },
  ),
  connections(
    "network-access",
    msg("Network access"),
    msg("expose backend remote pairing local machine interfaces host restart"),
    { localBackendManagementOnly: true },
  ),
  connections(
    "tailscale-https",
    msg("Tailscale HTTPS"),
    msg("serve magicdns endpoint remote secure network"),
    { desktopOnly: true, localBackendManagementOnly: true },
  ),
  connections(
    "wsl-backend",
    msg("WSL backend"),
    msg(
      "windows subsystem linux distro second server projects stop windows backend restart wsl only",
    ),
    {
      desktopOnly: true,
      windowsOnly: true,
      localBackendManagementOnly: true,
      wslAvailableOnly: true,
    },
  ),
  cloudConnection(
    "t3-connect",
    msg("T3 Connect"),
    msg("managed tunnel cloud other devices remote tunnels limit t3 chat"),
    { localEnvironmentOnly: true, desktopOnly: true },
  ),
  cloudConnection(
    "connect-device-approval",
    msg("Require approval for new devices"),
    msg("t3 connect devices approve deny trust revoke pairing code security account"),
    { managedTunnelOnly: true },
  ),
  cloudConnection(
    "hold-webhooks-while-offline",
    msg("Hold webhooks while offline"),
    msg("webhook automations offline queue mailbox t3 connect"),
    { localEnvironmentOnly: true, managedTunnelOnly: true },
  ),
  cloudConnection(
    "publish-agent-activity",
    msg("Publish agent activity"),
    msg("mobile push notifications live activities cloud tunnel"),
    { localEnvironmentOnly: true },
  ),
  connections(
    "mcp-url",
    msg("MCP URL"),
    msg("outside agents chatgpt claude codex hosted bot oauth server address copy"),
    { localEnvironmentOnly: true, targetId: "connections-environment" },
  ),
  connections(
    "preview-tunnel",
    msg("Preview tunnel"),
    msg("localhost loopback port forwarding open on this device browser tabs stream security"),
  ),
  connections(
    "connection-permissions",
    msg("Permissions of this connection"),
    msg("administrative permissions scope granted allowed session"),
  ),
  connections(
    "connections-environment",
    msg("This machine"),
    msg(
      "connections server backend local remote access administrative permissions scope pairing links qr code authorized clients sessions revoke endpoint",
    ),
  ),
  connections(
    "linked-environments",
    msg("Linked environments"),
    msg("link peer another machine vps agents work there handoff pairing code"),
    { peerLinksOnly: true, targetId: "linked-environments" },
  ),
  connections(
    "remote-environments",
    msg("Environments"),
    msg("add pair rename label backend host code ssh config agent tunnel saved t3 connect"),
  ),
  connections(
    "load-balancing",
    msg("Load balancing"),
    msg(
      "automatic machine environment resources cpu memory capacity preference weight shared projects",
    ),
  ),
  connections(
    "pull-request-routing",
    msg("Pull request sharing"),
    `pull request routing trusted environments shared credentials permissions read actions source control ${SOURCE_CONTROL_HOST_LABELS}`,
  ),
  secrets("secret-providers", msg("Secret providers"), msg("1password vault credentials api key")),
  secrets(
    "secret-providers-add",
    msg("Add secret provider"),
    msg("new 1password vault op cli account"),
    { targetId: "secret-providers" },
  ),
  archive("archive", msg("Archived conversations"), msg("restore reopen deleted history projects")),
] as const satisfies ReadonlyArray<SettingsSearchItem>;

export type SettingsSearchItemId = (typeof SETTINGS_SEARCH_ITEMS)[number]["id"];

type AvailabilityCheck = (availability: SettingsSearchAvailability) => boolean;
const AVAILABILITY_CHECKS: ReadonlyArray<readonly [keyof SettingOptions, AvailabilityCheck]> = [
  ["cloudOnly", (state) => state.hasCloudPublicConfig],
  ["environmentOnly", (state) => state.hasEnvironment],
  ["providerSettingsOnly", (state) => state.hasProviderSettingsEnvironment],
  ["localBackendManagementOnly", (state) => state.canManageLocalBackend],
  ["localEnvironmentOnly", (state) => !state.localEnvironmentDisabled],
  ["primaryEnvironmentOnly", (state) => state.hasPrimaryEnvironment === true],
  ["wslAvailableOnly", (state) => state.isWslSettingsRowVisible],
  ["requiresThreadAutoSettlement", (state) => state.hasThreadAutoSettlement],
  ["managedTunnelOnly", (state) => state.managedTunnelActive === true],
  ["peerLinksOnly", (state) => state.hasPeerLinkHost === true],
  ["fastWorktreeCheckoutOnly", (state) => state.hasFastWorktreeCheckoutEnvironment === true],
  ["deleteOldToolCallsOnly", (state) => state.hasDeleteOldToolCallsEnvironment === true],
  ["agentFeedbackOnly", (state) => state.hasAgentFeedbackEnvironment === true],
  ["autoCollaborateOnly", (state) => state.hasAutoCollaborateEnvironment === true],
  ["telemetryOnly", (state) => state.hasTelemetryReceiver === true],
  ["secretProvidersOnly", (state) => state.hasSecretProvidersEnvironment === true],
  ["textGeneratorsOnly", (state) => state.hasTextGeneratorsEnvironment === true],
  ["webPushOnly", (state) => state.hasWebPush === true],
];

const catalog: readonly SettingsSearchItem[] = SETTINGS_SEARCH_ITEMS;
const SEARCH_TARGETS = new Map<string, SettingsSearchItem>();
const checksByItem = new Map<SettingsSearchItem, AvailabilityCheck[]>();
for (const item of catalog) {
  // A row's own id takes precedence over the first link pointing at it.
  SEARCH_TARGETS.set(item.id, item);
  if (item.targetId && !SEARCH_TARGETS.has(item.targetId)) SEARCH_TARGETS.set(item.targetId, item);
  const checks = AVAILABILITY_CHECKS.filter(([flag]) => item[flag]).map(([, check]) => check);
  if (checks.length > 0) checksByItem.set(item, checks);
}

const SETTINGS_CATEGORY_SCOPES: Readonly<Partial<Record<SettingsPath, SettingsSearchScope>>> = {
  "/settings/projects": "project",
  "/settings/source-control": "environment-defaults",
  "/settings/worktrees": "project-defaults",
  "/settings/connections": "connections",
  "/settings/access": "connections",
  "/settings/archived": "project-defaults",
};

const RENAMED_SETTINGS_PATHS: ReadonlyMap<string, SettingsPath> = new Map([
  ["/settings/integrations", "/settings/browser"],
  ["/settings/storage", "/settings/maintenance"],
  ["/settings/beta", "/settings/labs"],
]);
const SPLIT_SETTINGS_PATHS: ReadonlySet<string> = new Set([
  "/settings/general",
  "/settings/appearance",
  "/settings/source-control",
  "/settings/connections",
  ...RENAMED_SETTINGS_PATHS.keys(),
]);
// Section anchors that moved but are not search results themselves.
const MOVED_SECTION_ANCHORS: ReadonlyMap<string, SettingsPath> = new Map([
  ["text-generation", "/settings/instructions"],
  ["about", "/settings/about"],
]);
// Rows that moved off a page which still exists, by the page they left.
const MOVED_PAGE_ANCHORS: ReadonlyMap<string, ReadonlyMap<string, SettingsPath>> = new Map([
  [
    "/settings/general",
    new Map<string, SettingsPath>([["conversation-behavior", "/settings/threads"]]),
  ],
  [
    "/settings/about",
    new Map<string, SettingsPath>([
      ["app-updates", "/settings/general"],
      ["update-track", "/settings/general"],
      ["cli-command", "/settings/general"],
    ]),
  ],
  [
    "/settings/threads",
    new Map<string, SettingsPath>([
      ["default-permissions", "/settings/instructions"],
      ["response-streaming", "/settings/instructions"],
      ["usage-limits", "/settings/limits"],
      ["auto-resume-limited-threads", "/settings/limits"],
      ["auto-resume-quota-guard", "/settings/limits"],
      ["snooze-limited-threads", "/settings/limits"],
      ["text-generation", "/settings/instructions"],
      ["text-generation-model", "/settings/instructions"],
      ["thread-title-instructions", "/settings/instructions"],
    ]),
  ],
  [
    "/settings/providers",
    new Map<string, SettingsPath>([
      ["usage-providers", "/settings/limits"],
      ["compact-idle-threads", "/settings/instructions"],
    ]),
  ],
]);

/** Where an old settings link now lives. Its anchor finds the page its row moved to. */
export function movedSettingsPath(pathname: string, hash: string): SettingsPath | null {
  const moved = MOVED_PAGE_ANCHORS.get(pathname)?.get(hash);
  if (moved) return moved;
  if (!SPLIT_SETTINGS_PATHS.has(pathname)) return null;
  const to =
    SEARCH_TARGETS.get(hash)?.to ??
    MOVED_SECTION_ANCHORS.get(hash) ??
    RENAMED_SETTINGS_PATHS.get(pathname) ??
    null;
  return to === pathname ? null : to;
}

export function getSettingsSearchTargetScope(targetId: string) {
  const item = SEARCH_TARGETS.get(targetId);
  return item
    ? {
        title: item.title,
        scope: item.scope === undefined ? (SETTINGS_CATEGORY_SCOPES[item.to] ?? null) : item.scope,
        ...(item.requiresThreadAutoSettlement ? { requiresThreadAutoSettlement: true } : {}),
        ...(item.agentFeedbackOnly ? { agentFeedbackOnly: true } : {}),
        ...(item.autoCollaborateOnly ? { autoCollaborateOnly: true } : {}),
      }
    : null;
}

interface AutoSettlementSearchEnvironment {
  readonly environmentId: EnvironmentId;
  readonly connection: { readonly phase: EnvironmentConnectionPhase };
  readonly serverConfig: object | null;
}

export function isThreadAutoSettlementEnvironment(environment: AutoSettlementSearchEnvironment) {
  return environment.connection.phase === "connected" && environment.serverConfig !== null;
}

export function getThreadAutoSettlementSearchAvailability(
  environments: readonly AutoSettlementSearchEnvironment[],
  scope?: Pick<ResolvedSettingsScope, "kind" | "environmentIds">,
) {
  const eligibleEnvironmentIds = environments
    .filter(isThreadAutoSettlementEnvironment)
    .map((environment) => environment.environmentId);
  return {
    eligibleEnvironmentIds,
    isTargetAvailable:
      scope !== undefined &&
      scope.kind !== "unavailable" &&
      eligibleEnvironmentIds.some((id) => scope.environmentIds.includes(id)),
  };
}

export function isSettingsSearchScopeAvailable(
  requiredScope: SettingsSearchScope | null,
  scopeKind: ResolvedSettingsScope["kind"],
): boolean {
  switch (requiredScope) {
    case null:
    case "connections":
      return true;
    case "environment":
    case "checkout":
      return requiredScope === scopeKind;
    case "project":
      return scopeKind === "project" || scopeKind === "checkout";
    case "environment-defaults":
      return scopeKind === "environment" || scopeKind === "all";
    case "project-defaults":
      return (
        scopeKind === "environment" ||
        scopeKind === "all" ||
        scopeKind === "project" ||
        scopeKind === "checkout"
      );
  }
}

/** The catalog anchor and its title in the active language, for spreading onto a row. */
export function useSearchableSetting() {
  const m = useMessages();
  return (id: SettingsSearchItemId) => ({ id, title: m(SEARCH_TARGETS.get(id)!.title) });
}

export function filterAvailableSettingsSearchItems(
  availability: SettingsSearchAvailability,
): ReadonlyArray<SettingsSearchItem> {
  return catalog.filter((item) => {
    const feature = settingsItemFeature(item);
    if (feature && availability.supportedFeatures?.includes(feature) === false) return false;
    return checksByItem.get(item)?.every((check) => check(availability)) ?? true;
  });
}

const PAGES_WITH_SETTINGS: ReadonlySet<SettingsPath> = new Set(catalog.map((item) => item.to));

/** An entry's sub-pages. One whose settings are all unavailable is left out, as search does. */
export function settingsSubPages(
  entry: SettingsNavEntry,
  available: ReadonlyArray<SettingsSearchItem>,
  shownPage: string,
): ReadonlyArray<SettingsPath> {
  const items = settingsForThisPlatform(available);
  return entry.subPages.filter(
    (page) =>
      page === shownPage ||
      !PAGES_WITH_SETTINGS.has(page) ||
      items.some((item) => item.to === page),
  );
}

/** The settings that exist on this platform and app channel. */
export function settingsForThisPlatform(
  items: ReadonlyArray<SettingsSearchItem>,
): ReadonlyArray<SettingsSearchItem> {
  const platform = typeof navigator === "undefined" ? "" : navigator.platform;
  return items.filter(
    (item) =>
      (isElectron || item.desktopOnly !== true) &&
      (!item.releaseChannelOnly || HOSTED_APP_CHANNEL !== null) &&
      (!item.macOnly || isMacPlatform(platform)) &&
      (!item.windowsOnly || isWindowsPlatform(platform)),
  );
}

// Words for what to do with a setting rather than which one. A setting need not contain them, so
// "turn off confirmations" finds the confirmations.
const SEARCH_FILLER_WORDS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "and",
  "the",
  "my",
  "to",
  "of",
  "for",
  "in",
  "on",
  "off",
  "how",
  "do",
  "i",
  "can",
  "where",
  "is",
  "it",
  "change",
  "set",
  "setting",
  "settings",
  "turn",
  "make",
  "edit",
  "adjust",
  "configure",
  "use",
  "enable",
  "disable",
  "switch",
]);

// Words people search with, and the words settings here use for the same thing.
const SEARCH_SYNONYMS: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
  ["hotkey", ["shortcut", "keybinding"]],
  ["keybinding", ["shortcut"]],
  ["binding", ["shortcut"]],
  ["bigger", ["size", "zoom", "scale"]],
  ["larger", ["size", "zoom", "scale"]],
  ["smaller", ["size", "zoom", "scale"]],
  ["text", ["font"]],
  ["colour", ["color"]],
  ["notify", ["notification"]],
  ["alert", ["notification"]],
  ["microphone", ["voice", "dictation", "speech"]],
  ["mic", ["voice", "dictation", "speech"]],
  ["dictate", ["dictation", "voice"]],
]);

const SHORTCUT_WORDS: ReadonlySet<string> = new Set([
  "shortcut",
  "keybinding",
  "hotkey",
  "keyboard",
  "key",
  "binding",
]);

/** A query word, its singular, and the words settings use for it: a field may hold any. */
function searchWordForms(word: string) {
  const singular = word.endsWith("ies")
    ? `${word.slice(0, -3)}y`
    : word.length > 3 && word.endsWith("s") && !word.endsWith("ss")
      ? word.slice(0, -1)
      : word;
  return [
    ...new Set([
      word,
      singular,
      ...(SEARCH_SYNONYMS.get(word) ?? []),
      ...(SEARCH_SYNONYMS.get(singular) ?? []),
    ]),
  ];
}

function titleRank(title: string, phrase: string) {
  if (phrase.length === 0) return 0;
  return title === phrase ? 5 : title.startsWith(phrase) ? 4 : title.includes(phrase) ? 3 : 0;
}

type Translate = (message: string | Msg) => string;

function indexSetting(
  item: SettingsSearchItem,
  translate: Translate,
  sections: Map<SettingsPath, string>,
) {
  const title = normalizeSearchText(mSource(item.title));
  const displayedTitle = normalizeSearchText(translate(item.title));
  const section = SETTINGS_SECTION_LABELS[item.to];
  const navLabel = activeSettingsNavEntry(item.to, item.id)?.label ?? "";
  let translatedSection = sections.get(item.to);
  if (translatedSection === undefined) {
    translatedSection = normalizeSearchText(translate(section));
    sections.set(item.to, translatedSection);
  }
  const terms = item.searchTerms ?? [];
  // Normalization removes newlines, so a phrase cannot match across two fields.
  const text = [
    title,
    ...(item.to === "/settings/source-control" && item.scope === null
      ? ["diffs and pull requests"]
      : []),
    normalizeSearchText(PREVIOUS_LABELS[item.to] ?? ""),
    normalizeSearchText(navLabel),
    normalizeSearchText(section),
    displayedTitle,
    normalizeSearchText(translate(navLabel)),
    translatedSection,
    ...terms.map((term) => normalizeSearchText(mSource(term))),
    ...terms.map((term) => normalizeSearchText(translate(term))),
  ].join("\n");
  return { title, displayedTitle, text };
}

function createSearchIndex(locale: string) {
  return {
    locale,
    sections: new Map<SettingsPath, string>(),
    entries: new WeakMap<SettingsSearchItem, ReturnType<typeof indexSetting>>(),
  };
}

// GT replaces its resolver on catalog changes. Filtered lists share immutable item objects.
const searchIndexes = new WeakMap<Translate, ReturnType<typeof createSearchIndex>>();

export function searchSettings(
  query: string,
  items: ReadonlyArray<SettingsSearchItem> = catalog,
  translate: Translate = mSource,
): ReadonlyArray<SettingsSearchItem> {
  const normalizedQuery = normalizeSearchText(query);
  if (normalizedQuery.length === 0) return [];
  const words = normalizedQuery.split(" ");
  const named = words.filter((word) => !SEARCH_FILLER_WORDS.has(word));
  const required = named.length > 0 ? named : words;
  const forms = required.map(searchWordForms);
  const phrase = required.join(" ");
  // A shortcut is a shortcut already: "preview shortcut" ranks the shortcuts by "preview".
  const commandPhrase = required
    .filter((_, i) => !forms[i]!.some((form) => SHORTCUT_WORDS.has(form)))
    .join(" ");
  const asksForShortcut = commandPhrase !== phrase;
  const matches = (text: string) =>
    forms.every((alternatives) => alternatives.some((form) => text.includes(form)));
  const locale = getLocale();
  let index = searchIndexes.get(translate);
  if (!index || index.locale !== locale) {
    index = createSearchIndex(locale);
    searchIndexes.set(translate, index);
  }
  const results: { item: SettingsSearchItem; rank: number; demoted: boolean }[] = [];
  for (const item of settingsForThisPlatform(items)) {
    let entry = index.entries.get(item);
    if (!entry) {
      entry = indexSetting(item, translate, index.sections);
      index.entries.set(item, entry);
    }
    const { title, displayedTitle, text } = entry;
    if (!matches(text)) continue;
    const isCommand = item.to === "/settings/keybindings";
    const rank =
      Math.max(
        titleRank(title, normalizedQuery),
        titleRank(title, phrase),
        titleRank(displayedTitle, normalizedQuery),
        titleRank(displayedTitle, phrase),
        isCommand && title === `toggle ${commandPhrase}` ? 5 : 0,
        isCommand && asksForShortcut ? titleRank(title, commandPhrase) : 0,
      ) ||
      (matches(title) || matches(displayedTitle)
        ? 2
        : text.includes(normalizedQuery) || text.includes(phrase)
          ? 1
          : 0);
    // Exact actions, including a toggle named by the thing it opens, lead broad matches.
    const demoted = item.secondary === true && !asksForShortcut && rank < 5;
    results.push({ item, rank, demoted });
  }
  return results
    .sort((left, right) => Number(left.demoted) - Number(right.demoted) || right.rank - left.rank)
    .map(({ item }) => item);
}

// These rows only exist with separate fonts on, so a search jump to one turns them on.
const ADVANCED_TYPOGRAPHY_TARGET_IDS: ReadonlySet<string> = new Set([
  "prompt-font",
  "terminal-font",
]);

export function isAdvancedTypographyTarget(targetId: string): boolean {
  return ADVANCED_TYPOGRAPHY_TARGET_IDS.has(targetId);
}

/**
 * Opens the persisted section a search result lives in before jumping to it, so
 * its row is mounted to scroll to. The terminal reads the same flag, so it must
 * stay on after the jump.
 */
export function revealSettingsSearchTarget(targetId: string): void {
  if (isAdvancedTypographyTarget(targetId)) {
    writeLocalStorageValue(TYPOGRAPHY_ADVANCED_STORAGE_KEY, true, false, Schema.Boolean);
  }
}
