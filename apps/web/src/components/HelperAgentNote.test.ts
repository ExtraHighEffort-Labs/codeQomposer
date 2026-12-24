import {
  DEFAULT_SERVER_SETTINGS,
  PROVIDER_DISPLAY_NAMES,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveHelperAgentLabel } from "./HelperAgentNote";

const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claudeAgent");
const provider = (instanceId: ProviderInstanceId, enabled: boolean): ServerProvider =>
  ({
    instanceId,
    driver: ProviderDriverKind.make(instanceId),
    enabled,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    version: null,
    checkedAt: "2026-11-28T00:00:00Z",
    models: [],
    slashCommands: [],
    skills: [],
  }) as ServerProvider;
const settings = (writer: ServerSettings["sourceControlWriterModelSelection"]): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  textGenerationModelSelection: { instanceId: codex, model: "luna" },
  sourceControlWriterModelSelection: writer,
});
const name = (instanceId: string) =>
  PROVIDER_DISPLAY_NAMES[ProviderDriverKind.make(instanceId)] ?? instanceId;

describe("resolveHelperAgentLabel", () => {
  it("names the dedicated writer model when it can run", () => {
    expect(
      resolveHelperAgentLabel(
        settings({ instanceId: claude, model: "sonnet" }),
        [provider(codex, true), provider(claude, true)],
        null,
        "writer",
      ),
    ).toBe(`${name("claudeAgent")} · sonnet`);
  });

  it("names the text generation model the server falls back to, so the label never misleads", () => {
    expect(
      resolveHelperAgentLabel(
        settings({ instanceId: claude, model: "sonnet" }),
        [provider(codex, true), provider(claude, false)],
        null,
        "writer",
      ),
    ).toBe(`${name("codex")} · luna`);
    expect(resolveHelperAgentLabel(settings(null), [provider(codex, true)], null, "writer")).toBe(
      `${name("codex")} · luna`,
    );
  });
});
