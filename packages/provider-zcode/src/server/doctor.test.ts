import { assert, it } from "@effect/vitest";

import { readZCodeDoctor } from "./doctor.ts";
import { doctorReport } from "./fakeZCode.testkit.ts";

it("tells a verified ZCode, limited mode and a saved runtime apart", () => {
  assert.deepInclude(readZCodeDoctor(doctorReport("signedIn")), { type: "signedIn" });
  const reportOf = (result: ReturnType<typeof doctorReport>) => {
    const check = readZCodeDoctor(result);
    assert.isTrue("report" in check);
    return "report" in check ? check.report : undefined;
  };
  assert.deepInclude(reportOf(doctorReport("limited")), {
    verified: false,
    desktopVersion: "4.2.1",
  });
  const saved = doctorReport("signedIn");
  assert.deepInclude(
    reportOf({
      ...saved,
      stdout: saved.stdout
        .replace("ZCode Desktop 4.2.0", "ZCode Desktop 4.3.0")
        .replace("Runtime · installed", "Runtime · retained"),
    }),
    { verified: true, desktopVersion: "4.3.0", runtime: "retained", runtimeVersion: "4.2.0" },
  );
});

it("never takes a failed or unknown check for a sign-in", () => {
  const { stdout } = doctorReport("signedIn");
  assert.equal(readZCodeDoctor(doctorReport("signedOut")).type, "signedOut");
  for (const [result, type] of [
    [{ code: 0, stdout: "A later version with other words", stderr: "" }, "failed"],
    [{ code: 1, stdout, stderr: "ZCode ACP · Something new" }, "failed"],
  ] as const) {
    assert.equal(readZCodeDoctor(result).type, type);
  }
});

it("does not ask to install what is there while ZCode Desktop updates", () => {
  const messageOf = (stderr: string) => {
    const check = readZCodeDoctor({ code: 1, stdout: "", stderr });
    return check.type === "failed" ? check.message : check.type;
  };
  // What zcode-acp.exe 0.1.4 prints when it can start no Node.js.
  const noNode =
    "Install ZCode Desktop for this Windows user and restart the provider. If Desktop is installed, wait for its update to finish or install Windows x64 Node.js 24+.";
  assert.include(messageOf(noNode), "found no Node.js to run on");
  assert.include(
    messageOf("ZCode ACP · Install ZCode Desktop with its bundled CLI"),
    "wait for it to finish",
  );
});
