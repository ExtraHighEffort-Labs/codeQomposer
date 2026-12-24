import { ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import {
  canRerunCommand,
  discoveredServerForLink,
  matchesServerTarget,
} from "./terminalTargets.logic";

it("keeps paths on the discovered server and excludes other ports, hosts and credentials", () => {
  const servers = [
    {
      pid: 42,
      port: 5173,
      host: "127.0.0.1",
      url: "http://127.0.0.1:5173/",
      processName: "vite",
      terminal: null,
      agent: { threadId: ThreadId.make("thread") },
    },
  ];
  const resolve = (href: string) => discoveredServerForLink(new URL(href), servers)?.url;
  expect(resolve("http://localhost:5173/book")).toBe("http://127.0.0.1:5173/book");
  expect(resolve("http://[::1]:5173//other/path")).toBe("http://127.0.0.1:5173//other/path");
  expect(resolve("http://localhost:5174/")).toBeUndefined();
  expect(resolve("http://other.test:5173/")).toBeUndefined();
  expect(resolve("https://localhost:5173/")).toBeUndefined();
  expect(resolve("http://user@localhost:5173/")).toBeUndefined();
  expect(resolve("http://localhost:5173/?token=example")).toBeUndefined();
  expect(
    discoveredServerForLink(new URL("http://localhost:5173/"), [
      { ...servers[0]!, url: "http://localhost:5174/" },
    ]),
  ).toBeNull();
});

it("rejects a reused server port or changed owner while confirmation is open", () => {
  const server = {
    pid: 42,
    port: 5173,
    url: "http://localhost:5173/",
    processName: "vite",
    terminal: { threadId: ThreadId.make("thread"), terminalId: "shell" },
    agent: null,
  };
  expect(matchesServerTarget(server, { ...server })).toBe(true);
  for (const change of [
    { pid: 43 },
    { port: 5174 },
    { processName: "another process" },
    { terminal: { ...server.terminal, terminalId: "other" } },
    { terminal: null, agent: { threadId: server.terminal.threadId } },
  ]) {
    expect(matchesServerTarget(server, { ...server, ...change })).toBe(false);
  }
});

it("only reruns a single command in the reviewed workspace", () => {
  expect(canRerunCommand("echo café", "/repo", "/repo")).toBe(true);
  expect(canRerunCommand("echo café", "/repo", "/other")).toBe(false);
  expect(canRerunCommand("echo café", null, null)).toBe(false);
  for (const command of ["  ", "one\rtwo", "one\ntwo", "\x1b[A", "a\x7f", "a\u009bA"]) {
    expect(canRerunCommand(command, "/repo", "/repo")).toBe(false);
  }
});
