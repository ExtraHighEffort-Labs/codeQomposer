import { cn } from "../lib/utils";

/**
 * The codeQomposer mark: a ring with one yellow point. The ring is the work; the point is where it
 * waits for you. Mirrors assets/codeqomposer/app-icon.svg.
 */
export function HarnessMark({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      className={cn("mh-mark size-7 shrink-0", className)}
      focusable="false"
    >
      <circle cx="11" cy="11" r="7.2" className="stroke-current" strokeWidth="2.6" />
      <circle
        cx="18.6"
        cy="18.6"
        r="3"
        className="fill-you stroke-(--mh-mark-ground)"
        strokeWidth="1.4"
      />
    </svg>
  );
}
