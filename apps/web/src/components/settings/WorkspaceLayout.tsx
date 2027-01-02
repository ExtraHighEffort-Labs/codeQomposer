import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  FolderIcon,
  MessagesSquareIcon,
  PanelRightIcon,
  RotateCcwIcon,
  SquareTerminalIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { interfaceFontSizeAtom, interfaceScale } from "../../appearanceFonts";
import { useComposerDraftStore } from "../../composerDraftStore";
import { readLocalStorageValue, useLocalStorage } from "../../hooks/useLocalStorage";
import { getPreviewPanelMaxWidth } from "../../hooks/usePreviewPanelInlineSize";
import { useViewportSize } from "../../hooks/useViewportSize";
import { CHAT_COLUMN_MIN_WIDTH, PREVIEW_PANEL_MIN_WIDTH } from "../../rightPanelLayout";
import { useQuietThreadShell } from "../../state/entities";
import { DEFAULT_THREAD_TERMINAL_HEIGHT } from "../../types";
import { getAppModalReturnThreadTarget } from "../sidebar/mainAppLocation";
import { resolveThreadSidebarLayout } from "@t3tools/client-runtime/state/thread-sidebar-width";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { useSidebar } from "../ui/sidebar";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  matchesWorkspaceScope,
  currentLayout,
  applyWorkspaceLayout,
  resetWorkspaceLayout,
  restoreArrangement,
  SavedArrangements,
  type WorkspaceLayout,
  type ConversationLayout,
} from "./WorkspaceLayout.logic";

const arrangementsKey = "codeqomposer:workspace-arrangements:v1";

export function CustomizeLayout() {
  const gt = useGT();
  const target = getAppModalReturnThreadTarget();
  const serverRef = target?.kind === "server" ? target.threadRef : null;
  const draft = useComposerDraftStore((store) =>
    target?.kind === "draft" ? store.getDraftSession(target.draftId) : null,
  );
  const thread = useQuietThreadShell(serverRef);
  const { scope } = useSettingsScope();
  const ref = serverRef ?? (draft && scopeThreadRef(draft.environmentId, draft.threadId));
  const selected =
    ref && matchesWorkspaceScope(scope, ref, thread?.projectId ?? draft?.projectId) ? ref : null;
  return (
    <LayoutEditor
      key={selected ? scopedThreadKey(selected) : "device"}
      threadRef={selected}
      title={thread?.title || (draft ? gt`Current draft` : gt`Current conversation`)}
    />
  );
}

function LayoutEditor({ threadRef, title }: { threadRef: ScopedThreadRef | null; title: string }) {
  const gt = useGT();
  const sidebar = useSidebar();
  const [layout, setLayout] = useState(() => currentLayout(sidebar.open, threadRef));
  // Crossing the narrow width folds or reopens Projects, which is not an edit to apply.
  const [projectsShown, setProjectsShown] = useState(sidebar.open);
  if (sidebar.open !== projectsShown) {
    setProjectsShown(sidebar.open);
    if (layout.projectsOpen === projectsShown) {
      setLayout({ ...layout, projectsOpen: sidebar.open });
    }
  }
  const [message, setMessage] = useState("");
  const [name, setName] = useState("");
  const [invalidName, setInvalidName] = useState(false);
  const [removed, setRemoved] = useState<(typeof SavedArrangements.Type)[number] | null>(null);
  const [arrangements, saveArrangements] = useLocalStorage(arrangementsKey, [], SavedArrangements);
  const id = useId();
  const scale = interfaceScale(useAtomValue(interfaceFontSizeAtom));
  const { conversation } = layout;
  const { width, height } = useViewportSize();
  const viewport = width < 768 ? 1120 : width;
  const sidebarBounds = resolveThreadSidebarLayout(viewport, null, scale);
  const projectsWidth = layout.projectsWidth ?? sidebarBounds.width;
  const available = viewport - (layout.projectsOpen ? projectsWidth : 0);
  const beside = available >= CHAT_COLUMN_MIN_WIDTH + PREVIEW_PANEL_MIN_WIDTH;
  const toolsMax = getPreviewPanelMaxWidth(viewport, beside ? available : undefined);
  const requestedWidth =
    conversation?.width ?? Math.round(available * (layout.projectsOpen ? 0.51 : 0.672));
  const toolsWidth = Math.min(toolsMax, Math.max(PREVIEW_PANEL_MIN_WIDTH, requestedWidth));
  const update = (next: WorkspaceLayout) => {
    setLayout(next);
    setMessage(gt`Apply layout to use these changes.`);
  };
  const updateChat = (next: Partial<ConversationLayout>) => {
    if (conversation) update({ ...layout, conversation: { ...conversation, ...next } });
  };

  const apply = () => {
    try {
      const saved = applyWorkspaceLayout(layout, sidebar, threadRef);
      setMessage(
        saved ? gt`Layout applied.` : gt`Some layout changes could not be saved on this device.`,
      );
    } catch {
      setMessage(gt`Some layout changes could not be saved on this device.`);
    }
  };

  const changeSaved = (next: typeof SavedArrangements.Type) => {
    saveArrangements(next);
    const stored = readLocalStorageValue(arrangementsKey, [], SavedArrangements);
    if (JSON.stringify(next) === JSON.stringify(stored)) return true;
    setMessage(gt`Could not save arrangements on this device.`);
    return false;
  };

  return (
    <div data-cq-layout-editor="">
      <div data-cq-layout-map="" aria-hidden="true">
        {layout.projectsOpen && (
          <div style={{ flex: projectsWidth }}>
            <FolderIcon />
            <T>Projects</T>
          </div>
        )}
        {conversation?.tools !== "expanded" && (
          <div
            data-cq-layout-center=""
            style={{
              flex: Math.max(
                CHAT_COLUMN_MIN_WIDTH,
                available - (conversation?.tools === "beside" ? toolsWidth : 0),
              ),
            }}
          >
            <span>
              <MessagesSquareIcon />
              <T>Chat</T>
            </span>
            {conversation && (
              <span
                style={{
                  height:
                    Math.min(70, (100 * conversation.terminalHeight) / Math.max(754, height)) + "%",
                }}
              >
                <SquareTerminalIcon />
                <T>Terminal</T>
              </span>
            )}
          </div>
        )}
        {conversation && conversation.tools !== "hidden" && (
          <div style={{ flex: conversation.tools === "expanded" ? available : toolsWidth }}>
            <PanelRightIcon />
            <T>Tools</T>
          </div>
        )}
      </div>
      <fieldset>
        <legend>{gt`Projects · This device`}</legend>
        <label data-cq-layout-option="" htmlFor={id + "-open"}>
          <input
            id={id + "-open"}
            type="checkbox"
            name="projectsOpen"
            checked={layout.projectsOpen}
            onChange={(e) => update({ ...layout, projectsOpen: e.target.checked })}
          />
          <T>Show Projects on the left</T>
        </label>
        <Dimension
          label={gt`Projects width`}
          value={projectsWidth}
          automatic={layout.projectsWidth === null}
          min={sidebarBounds.minWidth}
          max={sidebarBounds.maxWidth}
          reset={() => update({ ...layout, projectsWidth: null })}
          onChange={(projectsWidth) => update({ ...layout, projectsWidth })}
        />
      </fieldset>
      {conversation ? (
        <fieldset>
          <legend>{gt`Conversation · ${{ title }}`}</legend>
          <div data-cq-layout-options="">
            {(["hidden", "beside", "expanded"] as const).map((tools) => (
              <label key={tools} htmlFor={id + tools} data-cq-layout-option="">
                <input
                  id={id + tools}
                  type="radio"
                  name={id + "tools"}
                  value={tools}
                  checked={conversation.tools === tools}
                  onChange={() => updateChat({ tools })}
                />
                {tools === "hidden"
                  ? gt`Hide tools`
                  : tools === "beside"
                    ? gt`Beside chat`
                    : gt`Expanded`}
              </label>
            ))}
          </div>
          <Dimension
            label={gt`Tools width`}
            value={toolsWidth}
            automatic={conversation.width === null}
            min={PREVIEW_PANEL_MIN_WIDTH}
            max={toolsMax}
            reset={() => updateChat({ width: null })}
            onChange={(width) => updateChat({ width })}
          />
          <Dimension
            label={gt`Terminal height`}
            value={conversation.terminalHeight}
            min={180}
            max={Math.max(600, Math.floor(height * 0.75))}
            reset={() => updateChat({ terminalHeight: DEFAULT_THREAD_TERMINAL_HEIGHT })}
            onChange={(terminalHeight) => updateChat({ terminalHeight })}
          />
          <p>
            {conversation.width !== null && toolsWidth !== conversation.width
              ? gt`Saved width ${{ width: conversation.width }} px. This window fits ${{ visible: toolsWidth }} px.`
              : width < 768 || !beside
                ? gt`On narrow screens tools open over chat. Widths apply when the panes fit side by side.`
                : gt`Widths adapt to the window. The terminal uses this height when docked below chat.`}
          </p>
        </fieldset>
      ) : (
        <p>
          <T>Open Settings from a conversation in this scope to adjust its tools and terminal.</T>
        </p>
      )}
      <div data-cq-layout-options="">
        <Button type="button" size="sm" onClick={apply}>
          <T>Apply layout</T>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => update(resetWorkspaceLayout(Boolean(threadRef)))}
        >
          <RotateCcwIcon />
          <T>Reset layout</T>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => {
            setLayout(currentLayout(sidebar.open, threadRef));
            setMessage("");
          }}
        >
          <T>Discard changes</T>
        </Button>
      </div>
      <p role="status">{message}</p>
      <form
        aria-labelledby={id + "-saved"}
        onSubmit={(event) => {
          event.preventDefault();
          const label = name.trim();
          if (
            !label ||
            arrangements.some((item) => item.name.toLowerCase() === label.toLowerCase())
          ) {
            setInvalidName(true);
            return;
          }
          setInvalidName(false);
          if (changeSaved([...arrangements, { name: label, layout }])) {
            setName("");
            setRemoved(null);
            setMessage(gt`Arrangement saved on this device. Apply layout to use it.`);
          }
        }}
      >
        <h3 id={id + "-saved"}>
          <T>Saved arrangements</T>
        </h3>
        {arrangements.length > 0 && (
          <ul>
            {arrangements.map((item) => (
              <li key={item.name}>
                <span>
                  {item.name}
                  <small>
                    {item.layout.conversation
                      ? gt`Projects, tools and terminal`
                      : gt`Projects only`}
                  </small>
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={gt`Load ${{ name: item.name }}`}
                  onClick={() => {
                    update(restoreArrangement(layout, item.layout));
                    if (!conversation && item.layout.conversation) {
                      setMessage(
                        gt`Only Projects can be applied here. Open Settings from a matching conversation to load all panes.`,
                      );
                    }
                  }}
                >
                  <T>Load</T>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost-destructive"
                  aria-label={gt`Delete ${{ name: item.name }}`}
                  onClick={() => {
                    if (changeSaved(arrangements.filter((entry) => entry.name !== item.name))) {
                      setRemoved(item);
                      setMessage(gt`Arrangement removed.`);
                    }
                  }}
                >
                  <T>Delete</T>
                </Button>
              </li>
            ))}
          </ul>
        )}
        {removed && (
          <div>
            <Button
              size="sm"
              type="button"
              variant="outline"
              onClick={() => {
                if (arrangements.some((item) => item.name === removed.name)) {
                  setMessage(gt`This name is already in use.`);
                  return;
                }
                if (changeSaved([...arrangements, removed])) {
                  setRemoved(null);
                  setMessage(gt`Arrangement restored.`);
                }
              }}
            >
              <T>Undo deletion</T>
            </Button>
          </div>
        )}
        <label htmlFor={id + "-name"}>
          <T>Arrangement name</T>
        </label>
        {invalidName && (
          <p role="alert" id={id + "-error"}>
            <T>Choose a unique arrangement name.</T>
          </p>
        )}
        <div data-cq-layout-options="">
          <div className="min-w-0 flex-1">
            <Input
              id={id + "-name"}
              name="arrangement"
              required
              maxLength={64}
              aria-invalid={invalidName || undefined}
              aria-describedby={invalidName ? id + "-error" : undefined}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setInvalidName(false);
              }}
            />
          </div>
          <Button size="sm" type="submit" variant="outline">
            <T>Save layout</T>
          </Button>
        </div>
      </form>
    </div>
  );
}

function Dimension({
  label,
  value,
  min,
  max,
  automatic,
  onChange,
  reset,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  automatic?: boolean;
  onChange: (value: number) => void;
  reset: () => void;
}) {
  const id = useId();
  const gt = useGT();
  return (
    <div data-cq-layout-dimension="">
      <label htmlFor={id}>{label}</label>
      <input
        type="range"
        name={id}
        id={id}
        min={Math.min(min, Math.floor(value))}
        max={Math.max(max, Math.ceil(value))}
        value={Math.round(value)}
        onChange={(event) => onChange(event.target.valueAsNumber)}
        aria-valuetext={automatic ? gt`Automatic` : gt`${{ value: Math.round(value) }} pixels`}
      />
      <span>{automatic ? gt`Auto` : gt`${{ value: Math.round(value) }} px`}</span>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={gt`Reset ${{ label }}`}
        onClick={reset}
      >
        <RotateCcwIcon />
      </Button>
    </div>
  );
}
