/* oxlint-disable shadcn/no-unknown-classes -- The engraved illustrations use the scoped ToolGuide.css layout. */
import {
  Blocks,
  CodeXml,
  FolderGit2,
  ListChecks,
  MonitorSmartphone,
  PanelsTopLeft,
  SlidersHorizontal,
  Theater,
} from "lucide-react";
import { LinearIcon } from "../Icons";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import stamp from "./stamp.svg";
import postmark from "./postmark.svg";
import mooring from "./mooring.svg";

const GH =
  "M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z";
export function GuideToolIcon({ name, size = 15 }: { name: string; size?: number }) {
  const key = name.toLowerCase();
  const attrs = { width: size, height: size, "aria-hidden": true } as const;
  if (key.includes("github"))
    return (
      <svg {...attrs} viewBox="0 0 16 16">
        <path fill="currentColor" d={GH} />
      </svg>
    );
  if (key.includes("figma"))
    return (
      <svg {...attrs} viewBox="0 0 24 24" strokeWidth="1.45" stroke="currentColor" fill="none">
        <path d="M12 2h-3.3a3.33 3.33 0 0 0 0 6.67h6.6a3.33 3.33 0 1 0 0-6.67H12v16.67a3.33 3.33 0 1 1-3.33-3.34H12M8.67 8.67a3.33 3.33 0 0 0 0 6.66" />
        <circle cx="15.33" cy="12" r="3.33" />
      </svg>
    );
  if (key.includes("linear")) return <LinearIcon {...attrs} />;
  const Icon = key.includes("playwright")
    ? Theater
    : key.includes("issues")
      ? PullRequestGlyph.pullRequest
      : key.includes("preview")
        ? PanelsTopLeft
        : key.includes("devices")
          ? MonitorSmartphone
          : key.includes("html")
            ? CodeXml
            : key.includes("tasks")
              ? ListChecks
              : key.includes("projects")
                ? FolderGit2
                : key.includes("environment")
                  ? SlidersHorizontal
                  : Blocks;
  return <Icon {...attrs} strokeWidth={1.65} />;
}

export function GuideVignette() {
  return <img src={mooring} width={168} height={96} alt="" />;
}
export function GuideStamp({ project, at }: { project: string; at: string }) {
  const date = new Date(at);
  const valid = Number.isFinite(date.getTime());
  const day = valid ? date.toLocaleDateString("en-US", { day: "numeric", month: "short" }) : "";
  return (
    <div className="ax-stampwrap" aria-hidden="true">
      <svg className="ax-stamp" width="58" height="68" viewBox="0 0 58 68">
        <image href={stamp} width="58" height="68" />
        <text
          x="29"
          y="58.4"
          fontSize="7.4"
          fontWeight="700"
          textAnchor="middle"
          fill="currentColor"
          textLength="43"
        >
          {project.slice(0, 11).toUpperCase()}
        </text>
      </svg>
      <svg className="ax-postmark" width="44" height="44" viewBox="0 0 44 44">
        <image href={postmark} width="44" height="44" />
        <g fontSize="5.9" textAnchor="middle" fill="currentColor">
          <text x="22" y="20.6">
            {day.toUpperCase()}
          </text>
          <text x="22" y="27.4">
            {valid ? date.getFullYear() : ""}
          </text>
        </g>
      </svg>
    </div>
  );
}
