import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ProviderCapabilities,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  sessions: [] as ReadonlyArray<{ providerInstanceId: string; capabilities: unknown }>,
}));

vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useQuietThreadProjection: ((ref: unknown) =>
    ref === null ? null : { projection: { providerSessions: state.sessions } }) as never,
}));

import { render } from "../../../test/render";
import { ComposerAgentReports } from "./ComposerAgentReports";

const THREAD = {
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
};
const CODEX = ProviderInstanceId.make("codex");

const capabilities = (streamsToolOutput: boolean) =>
  ({
    streaming: { streamsReasoning: true, streamsToolOutput },
    planning: { emitsProposedPlan: false, emitsTodoList: true },
    subagents: { supportsSubagents: true, exposesSubagentThreadIds: false },
    tools: { supportsMcpTools: true },
    turns: { supportsActiveSteering: true },
  }) as unknown as OrchestrationV2ProviderCapabilities;

it("lists what the chosen agent's latest session here says it reports", async () => {
  state.sessions = [
    { providerInstanceId: "codex", capabilities: capabilities(true) },
    { providerInstanceId: "codex", capabilities: capabilities(false) },
    { providerInstanceId: "claudeAgent", capabilities: capabilities(true) },
  ];
  await using screen = await render(
    <ComposerAgentReports
      threadRef={THREAD}
      instanceId={CODEX}
      agent="Codex"
      // Switched off here for now; a capability the agent lacks stays "not offered".
      off={{
        supportsActiveSteering: "Paused while this conversation compacts.",
        emitsProposedPlan: "x",
      }}
    />,
    { router: false },
  );
  const entry = screen.getByText("Streams reasoning");
  expect(screen.container.querySelector("details")?.open).toBe(false);
  const toggle = screen.getByText("Agent capabilities");
  await userEvent.click(toggle);
  await expect.element(entry).toBeVisible();
  expect(
    Array.from(screen.container.querySelectorAll("li"), (item) => [
      item.textContent,
      item.dataset.state,
    ]),
  ).toEqual([
    ["Streams reasoning", "supported"],
    ["Streams command output while it runs · Not offered by Codex", "unsupported"],
    ["Proposes plans itself · Not offered by Codex", "unsupported"],
    ["Reports a to-do list", "supported"],
    ["Runs subagents", "supported"],
    ["Subagents can be opened as conversations · Not offered by Codex", "unsupported"],
    ["Uses MCP tools", "supported"],
    [
      "Accepts a message during a turn · Off for now: Paused while this conversation compacts.",
      "off",
    ],
  ]);
  await userEvent.keyboard("{Enter}");
  await expect.element(entry).not.toBeVisible();
});

it("claims nothing for an agent that has not run in this conversation", async () => {
  state.sessions = [{ providerInstanceId: "claudeAgent", capabilities: capabilities(true) }];
  await using other = await render(
    <ComposerAgentReports threadRef={THREAD} instanceId={CODEX} agent="Codex" />,
    { router: false },
  );
  expect(other.container).toBeEmptyDOMElement();

  // A new conversation has no session to ask.
  await using draft = await render(
    <ComposerAgentReports threadRef={null} instanceId={CODEX} agent="Codex" />,
    { router: false },
  );
  expect(draft.container).toBeEmptyDOMElement();
});
