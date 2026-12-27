import type { DesignToken } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { DesignTweaks } from "./DesignTweaks";

/** A design whose saves are answered, and whose state arrives, only when the test says so. */
function Harness({ log, answers }: { log: string[]; answers: Array<() => void> }) {
  const [design, setDesign] = useState({ revision: 1, value: "8px" });
  const tokens: readonly DesignToken[] = [
    { name: "--radius", kind: "length", value: design.value },
  ];
  return (
    <DesignTweaks
      tokens={tokens}
      revision={design.revision}
      onPreview={(_, value) => log.push(`preview ${value}`)}
      onSettled={(_, value) => log.push(`settled ${value}`)}
      onCommit={(_, value) => {
        log.push(`save ${value}`);
        const revision = answers.length + 2;
        return new Promise((resolve) => {
          answers.push(() => {
            setDesign({ revision, value });
            resolve(revision);
          });
        });
      }}
    />
  );
}

it("saves the last value when it goes back before the first save is answered", async () => {
  const log: string[] = [];
  const answers: Array<() => void> = [];
  await using _screen = await render(<Harness log={log} answers={answers} />);
  const slider = page.getByRole("slider");
  const field = page.getByRole("textbox");

  await slider.click({ position: { x: 1, y: 8 } });
  const moved = (slider.element() as HTMLInputElement).value;
  await userEvent.fill(field, "8px");
  await userEvent.keyboard("{Enter}");
  expect(log.filter((entry) => entry.startsWith("save"))).toEqual([`save ${moved}px`, "save 8px"]);

  answers[0]!();
  await expect.element(field).toHaveValue("8px");
  expect(log.some((entry) => entry.startsWith("settled"))).toBe(false);
  answers[1]!();
  await vi.waitFor(() => expect(log.at(-1)).toBe("settled 8px"));
  await expect.element(field).toHaveValue("8px");

  await userEvent.fill(field, "8p");
  expect(log.at(-1)).toBe("preview null");
});
