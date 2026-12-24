import { expect, it, vi } from "vite-plus/test";

import { readMediaBlob } from "./mediaContent";

it("reports a failed fetch with its status", async () => {
  using _fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(null, { status: 404 }));

  await expect(readMediaBlob("https://example.com/image.png")).rejects.toThrow(
    "The file could not be fetched (HTTP 404).",
  );
});
