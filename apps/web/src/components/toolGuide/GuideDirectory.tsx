/* oxlint-disable shadcn/no-unknown-classes -- The native radio group uses the scoped GuideDirectory.css selectors. */
import type { ToolGuideRule, ToolGuideTool } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CircleHelp, CircleSlash, ShieldCheck } from "lucide-react";
import { useId } from "react";
import "./GuideDirectory.css";

const RULES: readonly ToolGuideRule[] = ["allow", "ask", "off"];

function RuleOptionText({ rule }: { readonly rule: ToolGuideRule }) {
  const gt = useGT();
  if (rule === "allow") {
    return (
      <>
        <ShieldCheck size={13} aria-hidden="true" />
        {gt`Allow`}
      </>
    );
  }
  if (rule === "ask") {
    return (
      <>
        <CircleHelp size={13} aria-hidden="true" />
        {gt`Ask first`}
      </>
    );
  }
  return (
    <>
      <CircleSlash size={13} aria-hidden="true" />
      {gt`Off`}
    </>
  );
}

export function GuideDirectoryRule({
  item,
  currentRule,
  disabled,
  setRule,
}: {
  item: ToolGuideTool;
  currentRule: ToolGuideRule;
  disabled: boolean;
  setRule: (name: string, rule: ToolGuideRule) => void;
}) {
  const gt = useGT();
  const radioName = useId();
  const changed = currentRule !== item.rule;
  return (
    <div className="w-56 max-w-full [--ap-edge:var(--border)] [--ap-hair:var(--border)] [--ap-ink:var(--foreground)] [--ap-mute:var(--muted-foreground)] [--ap-oat:var(--muted)] [--ap-on-accent:var(--primary-foreground)] [--ap-teal:var(--primary)] [--ap-teal-soft:var(--accent)]">
      <div data-guide-dir="page">
        <fieldset className="ap-seg flex overflow-hidden rounded-lg" disabled={disabled}>
          <legend className="sr-only">{gt`Permission for ${{ tool: item.name }}`}</legend>
          {RULES.map((option) => {
            const optionId = `${radioName}-${option}`;
            const checked = currentRule === option;
            const labelCls = checked ? (changed ? "ap-on ap-pend" : "ap-on") : undefined;
            return (
              <span key={option} className="ap-seg-opt grow">
                <input
                  id={optionId}
                  type="radio"
                  name={radioName}
                  value={option}
                  checked={checked}
                  className="sr-only"
                  onChange={() => setRule(item.name, option)}
                />
                <label htmlFor={optionId} className={labelCls}>
                  <RuleOptionText rule={option} />
                </label>
              </span>
            );
          })}
        </fieldset>
      </div>
    </div>
  );
}
