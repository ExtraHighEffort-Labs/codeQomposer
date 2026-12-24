import { describe, expect, it, vi } from "vite-plus/test";
import { saveFileSnapshot, type FileSaveOperations } from "./fileSaveCoordinator";

const file = { relativePath: "a", contents: "base\r\n", truncated: false, byteLength: 6 };

function setup() {
  const canPersist = vi.fn(() => true);
  const read = vi.fn<FileSaveOperations["read"]>().mockResolvedValue(file);
  const write = vi.fn<FileSaveOperations["write"]>().mockResolvedValue("saved");
  return { read, write, canPersist };
}

describe("explicit save", () => {
  it.each([
    { disk: null, result: "failed" },
    { disk: { ...file, truncated: true }, result: "failed" },
    { disk: { ...file, exists: false }, result: "failed" },
    { disk: { ...file, contents: "base\n" }, result: "conflict" },
    { disk: { ...file, contents: "draft" }, result: "saved" },
  ])(
    "does not overwrite a changed, unavailable or already saved file ($result)",
    async ({ disk, result }) => {
      const ops = setup();
      ops.read.mockResolvedValue(disk);
      expect(await saveFileSnapshot(ops, file.contents, "draft")).toBe(result);
      expect(ops.write).not.toHaveBeenCalled();
    },
  );

  it("checks access again if revoked while reading", async () => {
    const ops = setup();
    ops.canPersist.mockReturnValueOnce(true).mockReturnValue(false);
    expect(await saveFileSnapshot(ops, file.contents, "draft")).toBe("readonly");
    expect(ops.write).not.toHaveBeenCalled();
  });

  it("passes the raw baseline to the host and reports a change after the precheck", async () => {
    const ops = setup();
    ops.write.mockResolvedValue("conflict");
    expect(await saveFileSnapshot(ops, file.contents, "")).toBe("conflict");
    expect(ops.write).toHaveBeenCalledExactlyOnceWith("", "base\r\n");
  });
});
