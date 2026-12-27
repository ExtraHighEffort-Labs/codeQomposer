// oxlint-disable effecttsgo/node-builtin-import -- Inspect junctions without following them and bound directory reads with opendir.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { McpServerTransport, ProjectAgentSetupItem } from "@t3tools/contracts";
import { estimateTextTokens } from "@t3tools/provider-core/server/handoffBudget";
import { parse as parseJson, type ParseError } from "jsonc-parser";

import { readFile } from "../knowledge/KnowledgeScope.ts";
import { parseClaudeJson, parseCodexToml } from "../mcp/AgentMcpServers.ts";

export const safeName = (name: string) =>
  /^[\p{L}\p{N}_-][\p{L}\p{N}_.:-]{0,95}$/u.test(name) &&
  !/(?:^|[.:_-])(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|eyJ[\w-]+\.)/i.test(name);

export const invalidEndpoint = (transport: McpServerTransport | undefined) =>
  transport?.type === "http" &&
  !transport.url.includes("${") &&
  (!/^https?:\/\//i.test(transport.url) || !URL.canParse(transport.url));

async function directory(path: string) {
  if (!(await NodeFSP.lstat(path)).isDirectory() || (await NodeFSP.realpath(path)) !== path) {
    throw new Error("Unsafe project directory.");
  }
}

function localProject(root: string) {
  if (
    !NodePath.isAbsolute(root) ||
    /^[/\\]{2}/.test(root) ||
    NodePath.parse(root).root === NodePath.resolve(root)
  ) {
    return false;
  }
  const home = NodeOS.homedir();
  const relative = NodePath.relative(root, home);
  if (
    !NodePath.isAbsolute(relative) &&
    relative !== ".." &&
    !relative.startsWith(".." + NodePath.sep)
  ) {
    return false;
  }
  return !/^\.(?:t3|codex|claude|agents|cursor|gemini|kiro)(?:[/\\]|$)/i.test(
    NodePath.relative(home, root),
  );
}

export async function projectFiles(root: string, signal: AbortSignal) {
  const instructions: ProjectAgentSetupItem[] = [];
  const skills: ProjectAgentSetupItem[] = [];
  const mcpServers: ProjectAgentSetupItem[] = [];
  const problems = new Set<string>();
  const result = { instructions, skills, mcpServers, problems };
  const warn = (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT")
      problems.add("Some project files were unsafe, too large or unreadable.");
  };
  if (!localProject(root)) {
    problems.add("Project files are unavailable for this folder.");
    return result;
  }
  root = NodePath.resolve(root);
  try {
    await directory(root);
  } catch {
    problems.add("The project folder could not be inspected.");
    return result;
  }
  let remaining = 2_000_000;
  const inspect = async (relative: string) => {
    if (signal.aborted || remaining <= 0) {
      problems.add("The project file scan limit was reached.");
      return;
    }
    const parts = relative.split("/");
    let parent = root;
    try {
      for (const part of parts.slice(0, -1)) {
        parent = NodePath.join(parent, part);
        await directory(parent);
      }
      const { content } = await readFile(NodePath.join(root, relative));
      remaining -= Buffer.byteLength(content);
      return content;
    } catch (error) {
      warn(error as NodeJS.ErrnoException);
      return;
    }
  };
  const detected = { scope: "project", source: "detected", status: "detected" } as const;
  const rule = async (name: string) => {
    const content = await inspect(name);
    if (!content?.trim()) return false;
    instructions.push({ ...detected, name, tokens: estimateTextTokens(content) });
    return true;
  };
  if (!(await rule("AGENTS.override.md"))) await rule("AGENTS.md");
  for (const name of ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md", "GEMINI.md"]) {
    await rule(name);
  }
  for (const file of [".mcp.json", ".cursor/mcp.json", ".codex/config.toml"]) {
    const content = await inspect(file);
    if (content === undefined) continue;
    try {
      const toml = file.endsWith(".toml");
      if (!toml) {
        const errors: ParseError[] = [];
        parseJson(content, errors);
        if (errors.length) throw new Error("Invalid MCP configuration.");
      }
      const servers = toml ? parseCodexToml(content) : parseClaudeJson(content);
      for (const server of servers) {
        if (server.project !== undefined || !safeName(server.name)) continue;
        if (mcpServers.length >= 128) {
          problems.add("The project MCP server limit was reached.");
          break;
        }
        const invalid = server.unsupported || invalidEndpoint(server.transport);
        if (invalid && !server.disabled)
          problems.add("A project MCP server has an invalid or unsupported transport.");
        mcpServers.push({
          ...detected,
          name: server.name,
          status: server.disabled ? "disabled" : invalid ? "error" : "detected",
          tokens: server.disabled ? 0 : null,
        });
      }
    } catch {
      problems.add("A project MCP configuration could not be parsed.");
    }
  }
  for (const folder of [".agents/skills", ".claude/skills", ".claude/rules", ".cursor/rules"]) {
    try {
      const path = NodePath.join(root, folder);
      await directory(NodePath.dirname(path));
      await directory(path);
      let count = 0;
      for await (const entry of await NodeFSP.opendir(path)) {
        if (++count > 64 || signal.aborted || remaining <= 0) {
          problems.add("The project file scan limit was reached.");
          break;
        }
        if (!safeName(entry.name) || entry.name.includes(":")) continue;
        const name = folder + "/" + entry.name;
        if (folder.endsWith("/rules")) {
          if (entry.isFile() && /\.mdc?$/i.test(name)) await rule(name);
          continue;
        }
        if (!entry.isDirectory()) continue;
        const content = await inspect(name + "/SKILL.md");
        if (!content) continue;
        // Providers advertise skill metadata at startup and load the body only on invocation.
        const metadata = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)?.[1];
        const manual = /^disable-model-invocation:\s*true\s*$/im.test(metadata ?? "");
        skills.push({
          ...detected,
          name: entry.name,
          tokens: manual ? 0 : estimateTextTokens(metadata ?? entry.name),
        });
      }
    } catch (error) {
      warn(error as NodeJS.ErrnoException);
    }
  }
  return result;
}
