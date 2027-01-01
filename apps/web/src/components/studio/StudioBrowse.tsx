import { useGT } from "gt-react";
import { AppWindowIcon, ChevronDownIcon, HistoryIcon, PaletteIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Menu,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSearchInput,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import type { BrowseItem, BrowseKind, EarlierChats, StudioBrowseItems } from "./useStudioBrowse";
import "./StudioBrowse.css";

const SEARCH_FROM = 9;

interface BrowseProps {
  readonly items: StudioBrowseItems;
  /** The kind beside the chat now. */
  readonly current: BrowseKind | null;
  readonly onOpen: (kind: BrowseKind, item: BrowseItem, button: HTMLElement | null) => void;
}

/** Opens the project's designs, pages and pull requests without finding the message about them. */
export function StudioBrowse({ items, current, onOpen }: BrowseProps) {
  const gt = useGT();
  const kinds = [
    {
      kind: "design",
      label: gt({ context: "saved visual designs of the project" })`Designs`,
      Icon: PaletteIcon,
    },
    { kind: "preview", label: gt`Preview`, Icon: AppWindowIcon },
    {
      kind: "pull-request",
      label: gt({ context: "short for pull requests" })`PRs`,
      Icon: PullRequestGlyph.pullRequest,
    },
  ] as const;
  const earlierFor = (kind: BrowseKind) => (kind === "preview" ? items.earlier : null);
  const shown = kinds.filter(({ kind }) => items[kind].length > 0 || earlierFor(kind));
  if (shown.length === 0) return null;
  return (
    <div role="group" data-studio-browse="" aria-label={gt`Browse project work`}>
      {shown.map(({ kind, label, Icon }) => (
        <Kind
          key={kind}
          label={label}
          icon={<Icon aria-hidden />}
          items={items[kind]}
          earlier={earlierFor(kind)}
          current={current === kind}
          onOpen={(item, button) => onOpen(kind, item, button)}
        />
      ))}
    </div>
  );
}

function Kind({
  label,
  icon,
  items,
  earlier,
  current,
  onOpen,
}: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly items: readonly BrowseItem[];
  readonly earlier: EarlierChats | null;
  readonly current: boolean;
  readonly onOpen: (item: BrowseItem, button: HTMLElement | null) => void;
}) {
  const gt = useGT();
  const button = useRef<HTMLButtonElement>(null);
  const [search, setSearch] = useState("");
  const [only] = items;
  const look = {
    size: "compact",
    variant: current ? "secondary" : "ghost-muted",
    "aria-current": current || undefined,
  } as const;
  if (items.length === 1 && only && !earlier) {
    return (
      <Button {...look} ref={button} onClick={() => onOpen(only, button.current)}>
        {icon}
        {label}
      </Button>
    );
  }
  const words = search.trim().toLocaleLowerCase();
  const found = items.filter(({ tag, title, from }) =>
    `${tag} ${title} ${from}`.toLocaleLowerCase().includes(words),
  );
  return (
    <Menu onOpenChange={(open) => open && setSearch("")}>
      <MenuTrigger render={<Button {...look} ref={button} />}>
        {icon}
        {label}
        <ChevronDownIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup
        align="start"
        width="content"
        aria-label={label}
        // A panel that has just opened took focus, and one that covers the chat hides this button.
        finalFocus={() =>
          button.current?.closest("[inert]") ||
          button.current?.ownerDocument.activeElement?.closest("[data-studio-beside]")
            ? false
            : button.current
        }
      >
        {items.length >= SEARCH_FROM && (
          <MenuSearchInput
            aria-label={gt`Search`}
            placeholder={gt`Search`}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
        )}
        <div data-studio-browse-list="">
          {found.map((item) => (
            <MenuItem key={item.key} onClick={() => onOpen(item, button.current)}>
              <Badge variant="chip">{item.tag}</Badge>
              <MenuItemLabel dir={item.address ? "ltr" : "auto"}>{item.title}</MenuItemLabel>
              <span dir="auto" data-studio-browse-from="">
                {item.from}
              </span>
            </MenuItem>
          ))}
          {found.length === 0 && (
            <p role="status">{items.length === 0 ? gt`No saved pages found` : gt`No matches`}</p>
          )}
        </div>
        {earlier && (
          <>
            {/* Stays once used, so the keyboard keeps its place in the menu. */}
            <MenuSeparator />
            <MenuItem
              closeOnClick={false}
              disabled={earlier.state !== "unread"}
              onClick={earlier.read}
            >
              <HistoryIcon aria-hidden />
              {earlier.state === "unread"
                ? gt`Look in earlier chats (${{ count: earlier.count }})`
                : earlier.state === "loading"
                  ? gt`Loading…`
                  : gt`Earlier chats included`}
            </MenuItem>
          </>
        )}
      </MenuPopup>
    </Menu>
  );
}
