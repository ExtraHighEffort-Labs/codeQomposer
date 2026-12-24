import { createFileRoute, redirect } from "@tanstack/react-router";
import { ToolGuide } from "../components/toolGuide/ToolGuide";
import type { GuideTab } from "../components/toolGuide/guide";
import type { LibraryKind } from "../components/toolGuide/GuideArtifacts.logic";

interface ToolGuideSearch {
  env?: string | undefined;
  thread?: string | undefined;
  section?: GuideTab | undefined;
  item?: string | undefined;
  kind?: LibraryKind | undefined;
  page?: number | undefined;
}

function isGuideTab(value: unknown): value is GuideTab {
  return value === "tools" || value === "activity" || value === "artifacts" || value === "handoffs";
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function validateToolGuideSearch(raw: Record<string, unknown>): ToolGuideSearch {
  const { kind, page } = raw;
  // Include every optional key so invalid values cannot leak from unvalidated parent search.
  return {
    env: nonEmptyString(raw.env),
    thread: nonEmptyString(raw.thread),
    section: isGuideTab(raw.section) ? raw.section : undefined,
    item: nonEmptyString(raw.item),
    kind:
      kind === "website" || kind === "image" || kind === "document" || kind === "note"
        ? kind
        : undefined,
    page: typeof page === "number" && Number.isSafeInteger(page) && page > 0 ? page : undefined,
  };
}

export const Route = createFileRoute("/_chat/tools")({
  validateSearch: validateToolGuideSearch,
  beforeLoad: ({ search, location }) => {
    if (search.section === "tools") {
      throw redirect({
        to: "/settings/tools",
        search: { machine: search.env, thread: search.thread },
        hash: location.hash,
        replace: true,
      });
    }
  },
  component: ToolGuide,
});
