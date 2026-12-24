import { render } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts";
import { StrictMode } from "react";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { useFileSaveSession } from "./fileSaveSessions";

const target = {
  environmentId: EnvironmentId.make("file-save-sessions-browser"),
  cwd: "/workspace",
  relativePath: "README.md",
};

function EditorSurface() {
  const session = useFileSaveSession(target, () => {});
  return (
    <button type="button" onClick={() => session.change("base", "draft")}>
      Change
    </button>
  );
}
function MarkdownSurface() {
  const session = useFileSaveSession(target, () => {});
  return (
    <button type="button" onClick={session.discard}>
      {session.draft?.contents ?? "clean"}
    </button>
  );
}

describe("file save sessions in React", () => {
  it("retains the draft when switching surfaces under StrictMode until discard", async () => {
    await using screen = await render(
      <StrictMode>
        <EditorSurface />
      </StrictMode>,
      { router: false }, // The surfaces are isolated hook hosts.
    );
    await userEvent.click(screen.getByRole("button", { name: "Change" }));
    await screen.rerender(
      <StrictMode>
        <MarkdownSurface />
      </StrictMode>,
    );
    await userEvent.click(screen.getByRole("button", { name: "draft" }));
    await expect.element(screen.getByRole("button", { name: "clean" })).toBeVisible();
  });
});
