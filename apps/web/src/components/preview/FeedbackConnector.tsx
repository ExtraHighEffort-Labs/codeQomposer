import { useLayoutEffect, useRef } from "react";
import { observeResize } from "~/lib/observeResize";

import "./FeedbackConnector.css";

export function FeedbackConnector({ pin, model = false }: { pin: string; model?: boolean }) {
  const svg = useRef<SVGSVGElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the endpoints live in independently scrolled and resized columns
  useLayoutEffect(() => {
    const root = svg.current;
    const id = CSS.escape(pin);
    const row = document.querySelector<HTMLElement>(
      `[data-${model ? "model-note" : "feedback-row"}="${id}"]`,
    );
    const dot = document.querySelector<HTMLElement>(
      `[data-${model ? "model" : "feedback"}-pin="${id}"]`,
    );
    const list = row?.parentElement;
    const plane = dot?.parentElement;
    if (!root || !row || !dot || !list || !plane) return;
    const draw = () => {
      const start = row.getBoundingClientRect();
      const end = dot.getBoundingClientRect();
      const area = list.getBoundingClientRect();
      const x = start.right;
      const y = start.top + start.height / 2;
      const to = end.left + end.width / 2;
      const top = end.top + end.height / 2;
      const distance = (to - x) * 0.55;
      const visible =
        distance > 0 &&
        y >= area.top &&
        y <= area.bottom &&
        start.width &&
        end.width &&
        !dot.hasAttribute("data-hidden");
      const d = visible
        ? `M${x},${y} C${x + distance},${y} ${to - distance / 3},${top} ${to - end.width / 2},${top}`
        : "";
      for (const path of root.querySelectorAll("path")) path.setAttribute("d", d);
    };
    draw();
    const stop = observeResize([row, list, dot, plane], draw);
    const observer = new MutationObserver(draw);
    observer.observe(dot, { attributes: true, attributeFilter: ["style", "data-hidden"] });
    document.addEventListener("scroll", draw, true);
    window.addEventListener("resize", draw);
    return () => {
      stop();
      observer.disconnect();
      document.removeEventListener("scroll", draw, true);
      window.removeEventListener("resize", draw);
    };
  }, [pin, model]);
  return (
    <svg ref={svg} data-feedback-line="" aria-hidden="true">
      <path />
      <path />
    </svg>
  );
}
