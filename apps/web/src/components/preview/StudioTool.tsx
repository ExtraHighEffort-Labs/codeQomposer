import type { ComponentProps } from "react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function StudioTool({
  label,
  hint,
  children,
  ...props
}: Omit<ComponentProps<"button">, "title"> & { label: string; hint?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<button type="button" aria-label={label} {...props} />}>
        {children}
      </TooltipTrigger>
      <TooltipPopup>{hint ?? label}</TooltipPopup>
    </Tooltip>
  );
}
