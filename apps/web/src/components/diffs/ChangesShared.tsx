import { useGT } from "gt-react";
import { FileText, type LucideIcon } from "lucide-react";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import type { ButtonHTMLAttributes } from "react";

export function Tool({
  icon: Icon,
  label,
  active,
  children,
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: LucideIcon;
  label: string;
  active?: boolean | undefined;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            aria-label={label}
            type="button"
            aria-pressed={active}
            className={(children ? "cr-btn " : "cr-icon ") + className}
            {...props}
          >
            <Icon size={16} aria-hidden />
            {children}
          </button>
        }
      />
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}
export function FileMark({ name }: { name: string }) {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "tsx" || ext === "jsx")
    return (
      <svg
        className="cr-react"
        aria-hidden
        viewBox="0 0 24 24"
        width="17"
        height="17"
        stroke="currentColor"
        strokeWidth="1.55"
        fill="none"
      >
        <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" />
        {[0, 60, 120].map((d) => (
          <ellipse key={d} rx="11" ry="4" cx="12" cy="12" transform={"rotate(" + d + " 12 12)"} />
        ))}
      </svg>
    );
  if (name.includes(".test."))
    return (
      <svg
        className="cr-spec"
        aria-hidden
        width="17"
        height="17"
        viewBox="0 0 24 24"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
        stroke="currentColor"
      >
        <path d="M9 3h6M10 3v6L4 19q-1 2 2 2h12q3 0 2-2L14 9V3M8 14h8" />
      </svg>
    );
  return ext === "ts" || ext === "js" ? (
    <span className={"cr-ft " + ext} aria-hidden>
      {ext.toUpperCase()}
    </span>
  ) : ext === "css" ? (
    <span className="cr-ft css" aria-hidden>
      #
    </span>
  ) : (
    <FileText size={16} aria-hidden />
  );
}
export function Numbers({ plus, minus }: { plus: number; minus: number }) {
  const gt = useGT();
  return (
    <span
      className="cr-counts"
      aria-label={gt`${{ added: plus }} lines added, ${{ removed: minus }} removed`}
    >
      {plus > 0 && <span>+{plus}</span>}
      {minus > 0 && <em>−{minus}</em>}
    </span>
  );
}
