import { assert, describe, it } from "@effect/vitest";

import { fullControlCommand, makeRefusedSandboxFolder } from "./sandboxNotice.ts";

describe("makeRefusedSandboxFolder", () => {
  const failure = (kind: string, folder: string) =>
    `Error: sandbox-local: windows-acl ${kind} grant failed: Win32Error: failed (Win32 5): grantWrite(${folder}). The command did not run.`;
  const refused = (output: string, kind: "execute" | "other" = "execute") => {
    const read = makeRefusedSandboxFolder({ workspace: ["C:\\Dev\\app"], temp: ["C:\\Temp"] });
    const call = { sessionUpdate: "tool_call_update", toolCallId: "call" } as const;
    read({ sessionId: "session", update: { ...call, kind, status: "pending" } });
    return read({
      sessionId: "session",
      update: { ...call, status: "failed", rawOutput: output },
    });
  };
  it.each([
    ["the project", failure("workspace", "c:/dev/APP/"), "C:\\Dev\\app"],
    ["the temporary folder", failure("temp", "C:\\Temp\\dsh-a1B2c3"), "C:\\Temp"],
    ["another folder", failure("workspace", "C:\\Windows"), undefined],
    ["another temporary folder", failure("temp", "C:\\Dev\\app"), undefined],
    ["a folder with a command in it", failure("workspace", 'C:\\x"; calc.exe; "'), undefined],
    ["a folder with a line break", failure("workspace", "C:\\Dev\\app\u0085"), undefined],
  ])("reads %s", (_name, output, folder) => {
    assert.equal(refused(output), folder);
  });

  it("ignores the same text from any other tool", () => {
    assert.isUndefined(refused(failure("workspace", "C:\\Dev\\app"), "other"));
  });
});

describe("fullControlCommand", () => {
  it.each([
    ["C:\\Dev\\my app", '"C:\\Dev\\my app"'],
    // PowerShell would drop `$app` and grant the parent folder instead.
    ["C:\\Dev\\$app", "'C:\\Dev\\$app'"],
    ["C:\\it's $5", "'C:\\it''s $5'"],
    ["D:\\", '"D:\\."'],
  ])("names %s exactly", (folder, argument) => {
    assert.equal(
      fullControlCommand(folder, "PC\\tester"),
      `icacls ${argument} /grant "PC\\tester:(OI)(CI)F"`,
    );
  });
});
