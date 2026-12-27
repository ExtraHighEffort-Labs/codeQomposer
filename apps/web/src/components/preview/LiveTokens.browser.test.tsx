import type { ProjectReadFileResult } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { FileSaveOperations } from "../files/fileSaveCoordinator";
import { TokenControls } from "./LiveTokens";

const readResult = (contents: string): ProjectReadFileResult => ({
  relativePath: "src/tokens.css",
  contents,
  byteLength: contents.length,
  truncated: false,
});

type Write = FileSaveOperations["write"];

/** The panel over a file that the test also edits, as an agent would. */
function Harness({
  disk,
  write,
  ready = async () => {},
}: {
  disk: { readonly css: string };
  write: Write;
  /** Holds back the reads of the file. */
  ready?: () => Promise<void>;
}) {
  const [read, setRead] = useState(() => readResult(disk.css));
  return (
    <TokenControls
      historyKey="project"
      path="src/tokens.css"
      paths={["src/tokens.css"]}
      onChoose={() => {}}
      onReload={null}
      ask={null}
      read={read}
      unsaved={false}
      access={{
        operations: {
          canPersist: () => true,
          read: async () => {
            await ready();
            return readResult(disk.css);
          },
          write,
        },
        shown: () => read,
        refresh: () => setRead(readResult(disk.css)),
      }}
    />
  );
}

it("keeps a typed value when the agent changed it first, and saves it only when asked", async () => {
  const css = (radius: string) => `:root {\r\n  --radius: ${radius}; /* cards */\r\n}\r\n`;
  const disk = { css: css("8px") };
  const write = vi.fn<Write>(async (next, expected) => {
    if (disk.css !== expected) return "conflict";
    disk.css = next;
    return "saved";
  });
  await using _screen = await render(<Harness disk={disk} write={write} />);
  const field = page.getByRole("textbox", { name: "Radius value" });

  await userEvent.fill(field, "12px");
  disk.css = css("20px");
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByText("It was changed to 20px in the meantime. Your value is 12px."))
    .toBeVisible();
  await expect.element(field).toHaveValue("12px");
  expect(write).not.toHaveBeenCalled();

  await page.getByRole("button", { name: "Use my value" }).click();
  await vi.waitFor(() => expect(disk.css).toBe(css("12px")));
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  await expect.element(page.getByRole("group", { name: "CSS variables" })).toHaveFocus();
  await expect.element(field).toHaveValue("12px");

  await page.getByRole("button", { name: "Undo" }).click();
  await vi.waitFor(() => expect(disk.css).toBe(css("20px")));
  await expect.element(field).toHaveValue("20px");
});

it("asks once about a variable that was changed again before the first save was answered", async () => {
  const disk = { css: ":root { --radius: 8px; }" };
  const write = vi.fn<Write>(async (next) => {
    disk.css = next;
    return "saved";
  });
  const reading = Promise.withResolvers<void>();
  await using _screen = await render(
    <Harness disk={disk} write={write} ready={() => reading.promise} />,
  );
  const field = page.getByRole("textbox", { name: "Radius value" });

  await userEvent.fill(field, "12px");
  await userEvent.keyboard("{Enter}");
  await userEvent.fill(field, "14px");
  await userEvent.keyboard("{Enter}");
  disk.css = "@theme { --gap: 1px; } :root { --radius: 20px; }";
  reading.resolve();

  await expect
    .element(page.getByText("It was changed to 20px in the meantime. Your value is 14px."))
    .toBeVisible();
  expect(page.getByRole("alert").elements()).toHaveLength(1);
  // The block that appeared above does not take this one's place.
  await expect.element(field).toHaveValue("14px");
  await page.getByRole("button", { name: "Use my value" }).click();
  await vi.waitFor(() => expect(disk.css).toBe("@theme { --gap: 1px; } :root { --radius: 14px; }"));
});
