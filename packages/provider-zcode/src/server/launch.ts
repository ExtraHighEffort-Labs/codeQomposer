import type { AcpSpawnInput } from "@t3tools/provider-acp/server/AcpSessionRuntime";

const ROUTE_VARIABLE =
  /^(?:ZCODE_|ZAI_|Z_AI_|GLM_|ZHIPU|BIGMODEL|ANTHROPIC_|CLAUDE_|OPENAI_|AZURE_OPENAI_|OPENROUTER_|LITELLM_|GEMINI_|GOOGLE_API_KEY)/iu;
const KEY_VARIABLE = /(?:^|_)(?:API_?KEY|ACCESS_TOKEN|AUTH_TOKEN|BEARER_TOKEN|SECRET_KEY)$/iu;

/**
 * The environment ZCode starts with: the user's own, without anything that names a key or another
 * model route. Only the sign-in in ZCode Desktop pays for a request.
 */
export function zcodeEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(environment).filter(
      ([name, value]) =>
        value !== undefined &&
        (name.toUpperCase() === "ZCODE_ACP_WHISPER_MODEL" ||
          (!ROUTE_VARIABLE.test(name) && !KEY_VARIABLE.test(name))),
    ),
  );
}

/**
 * For everything but a conversation. An installed channel with automatic updates looks for one
 * whenever it starts, and a status check must not cause that.
 */
export const zcodeProbeEnvironment = (environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...zcodeEnvironment(environment),
  ZCODE_ACP_UPDATE_PROBE: "1",
});

export const zcodeSpawn = (input: {
  readonly executable: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly cwd: string;
}): AcpSpawnInput => ({
  command: input.executable,
  args: [],
  cwd: input.cwd,
  env: input.environment,
  extendEnv: false,
  shell: false,
});
