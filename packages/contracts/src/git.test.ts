import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { VcsStagedReview } from "./git.ts";

const decodeStagedReview = Schema.decodeSync(VcsStagedReview);
const encodeStagedReview = Schema.encodeUnknownSync(VcsStagedReview);

it("keeps whitespace in the paths and patch of a staged review", () => {
  const review = {
    cwd: "/repo",
    branch: "main",
    head: "abc",
    paths: [" leading.txt", "trailing.txt "],
    patch: " context\n+line \t\r\n",
    token: "review",
  };
  const decoded = decodeStagedReview(review);
  expect(decoded).toEqual(review);
  expect(encodeStagedReview(decoded)).toEqual(review);
});
