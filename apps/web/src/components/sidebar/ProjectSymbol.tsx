import { SquarePenIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { ProjectFavicon, type ProjectFaviconProject } from "../ProjectFavicon";

function ProjectScene({ title }: { title: string }) {
  let seed = 0;
  for (const ch of title.toLowerCase()) seed = Math.imul(seed, 31) + ch.charCodeAt(0);
  const scene = (seed >>> 0) % 3;
  return (
    <svg viewBox="0 0 26 26" aria-hidden="true" className="cq-project-scene size-full">
      {scene === 1 ? (
        <>
          <path fill="var(--symbol-mist)" d="M0 0h26v26H0Z" />
          <path d="M0 24 10 7l4 7 4-9 8 16v5H0Z" fill="var(--symbol-mountain)" />
          <path d="M2 26 13 14l5-9 1 10 7 7v4Z" fill="var(--symbol-pine)" />
          <path d="M6 14l4-7 3 6-3-2-1 2-1-1zm7 0 5-9 4 8-4-3-1 3-1-1Z" fill="var(--symbol-snow)" />
        </>
      ) : scene === 0 ? (
        <>
          <path fill="var(--symbol-peach)" d="M0 0h26v26H0Z" />
          <path d="M2 26v-8a12 12 0 0 1 24 0v8H18v-9a5 5 0 0 0-10 0v9Z" fill="var(--symbol-clay)" />
          <path d="M9 26v-8c1-10 11-12 17-5-6-3-9 2-9 5v8Z" fill="var(--symbol-cream)" />
        </>
      ) : (
        <>
          <path fill="var(--symbol-sky)" d="M0 0h26v26H0Z" />
          <circle cx="14" cy="12" r="7" fill="var(--symbol-sun)" />
          <path d="M0 13 26 19v7H0Z" fill="var(--symbol-sea)" />
          <path d="M0 22 26 15v11H0Z" fill="var(--symbol-deep)" />
        </>
      )}
    </svg>
  );
}

export function ProjectSymbol({
  project,
  fallbackProjects = [],
  size = 23,
  defer,
}: {
  project: ProjectFaviconProject & { isScratch?: boolean | undefined };
  fallbackProjects?: ComponentProps<typeof ProjectFavicon>["fallbackProjects"];
  size?: number;
  defer?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className="inline-grid shrink-0 place-items-center"
      style={{ width: size, height: size }}
    >
      {project.isScratch && !project.projectIcon && !project.faviconPath ? (
        <SquarePenIcon className="cq-project-scene size-full bg-foreground/5 p-1 text-muted-foreground" />
      ) : (
        <ProjectFavicon
          project={project}
          fallbackProjects={fallbackProjects}
          defer={defer}
          className="size-full"
          fallback={<ProjectScene title={project.title} />}
        />
      )}
    </span>
  );
}
