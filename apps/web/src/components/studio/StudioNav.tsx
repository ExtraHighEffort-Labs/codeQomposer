import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { AppWindowIcon, PaletteIcon } from "lucide-react";
import type { RefObject } from "react";

import { useAutoCollaborate } from "~/state/autoCollaborate";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import {
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
} from "../ui/menu";
import { useSidebar } from "../ui/sidebar";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { StudioBrowse } from "./StudioBrowse";
import { useStudioWork } from "./StudioWorkContext";
import type { StudioView } from "./studioView";
import type { BrowseItem } from "./useStudioBrowse";
import "./StudioNav.css";

export interface StudioNavProps {
  readonly view: StudioView;
  /** Its machine cannot be reached, so nothing of its work can open. */
  readonly paused: boolean;
  /** Settles once the page shows that view. */
  readonly onView: (view: StudioView) => Promise<void> | void;
}

function useStudioPages({ view, onView }: StudioNavProps) {
  const { items, current, pane } = useStudioWork();
  return {
    items,
    current,
    /** Choosing the page that is already shown puts away what stands beside or over it. */
    go: (next: StudioView) => pane.close(() => void onView(next)),
    show: async (item: BrowseItem, button: HTMLElement | null) => {
      item.select();
      if (view !== "room") await onView("room");
      pane.open(item.threadId, button);
    },
  };
}

/** The project's pages and its work, in the page's one bar. */
export function StudioNav(props: StudioNavProps) {
  const gt = useGT();
  const { items, current, go, show } = useStudioPages(props);
  const { view, paused } = props;
  return (
    <div data-studio-nav="">
      <ToggleGroup
        aria-label={gt`Project page`}
        value={[view]}
        onValueChange={([next]) => go(next === "room" || next === "overview" ? next : view)}
      >
        <ToggleGroupItem value="room">{gt`Room`}</ToggleGroupItem>
        <ToggleGroupItem value="overview">{gt`Overview`}</ToggleGroupItem>
      </ToggleGroup>
      <div data-studio-nav-work="" inert={paused}>
        <StudioBrowse
          items={items}
          current={current}
          onOpen={(_kind, item, button) => void show(item, button)}
        />
      </div>
    </div>
  );
}

/** The same pages as rows of a phone's menu. Each kind of work opens its newest. */
export function StudioNavMenu({
  trigger,
  ...props
}: StudioNavProps & { readonly trigger: RefObject<HTMLButtonElement | null> }) {
  const gt = useGT();
  const { items, go, show } = useStudioPages(props);
  const work = [
    {
      newest: items.design[0],
      label: gt({ context: "saved visual designs of the project" })`Designs`,
      Icon: PaletteIcon,
    },
    { newest: items.preview[0], label: gt`Preview`, Icon: AppWindowIcon },
    {
      newest: items["pull-request"][0],
      label: gt({ context: "short for pull requests" })`PRs`,
      Icon: PullRequestGlyph.pullRequest,
    },
  ];
  return (
    <>
      <MenuRadioGroup value={props.view} aria-label={gt`Project page`}>
        <MenuRadioItem value="room" closeOnClick onClick={() => go("room")}>
          {gt`Room`}
          <MenuRadioItemIndicator />
        </MenuRadioItem>
        <MenuRadioItem value="overview" closeOnClick onClick={() => go("overview")}>
          {gt`Overview`}
          <MenuRadioItemIndicator />
        </MenuRadioItem>
      </MenuRadioGroup>
      {work.map(
        ({ newest, label, Icon }) =>
          newest && (
            <MenuItem
              key={label}
              disabled={props.paused}
              onClick={() => void show(newest, trigger.current)}
            >
              <Icon aria-hidden />
              {label}
            </MenuItem>
          ),
      )}
      <MenuSeparator />
    </>
  );
}

/** Where the bar says you are. A phone keeps the Auto-collaborate switch out of sight, so says it. */
export function StudioPageName({
  environmentId,
  projectId,
  view,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly view: StudioView;
}) {
  const gt = useGT();
  const { isMobile } = useSidebar();
  const auto = useAutoCollaborate({ environmentId, projectId });
  if (view === "overview") return gt`Overview`;
  return isMobile && auto?.on ? gt`Team chat · Auto-collaborate on` : gt`Team chat`;
}
