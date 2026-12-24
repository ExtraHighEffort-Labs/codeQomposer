import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { projectListing } from "./ProjectsSettings.logic";

const desktop = EnvironmentId.make("desktop");
const laptop = EnvironmentId.make("laptop");
const at = (environmentId: EnvironmentId, phase: string) => ({
  environmentId,
  connection: { phase },
});

describe("projectListing", () => {
  it.each([
    ["a connection that is still opening", [at(desktop, "connecting")], []],
    ["a connected machine still sending its projects", [at(desktop, "connected")], [desktop]],
    ["a reconnecting machine", [at(desktop, "reconnecting"), at(laptop, "connected")], []],
  ] as const)(
    "is loading for %s, so a missing project may still arrive",
    (_, environments, unsettled) => {
      expect(projectListing(environments, unsettled, undefined).loading).toBe(true);
    },
  );

  it("names offline machines without treating a listed one as loading", () => {
    const listing = projectListing(
      [at(desktop, "connected"), at(laptop, "disconnected")],
      [],
      undefined,
    );
    expect(listing).toEqual({ loading: false, connected: true, offline: [laptop] });
  });

  it("looks only at the selected machine", () => {
    const environments = [at(desktop, "connecting"), at(laptop, "disconnected")];
    expect(projectListing(environments, [], laptop)).toEqual({
      loading: false,
      connected: false,
      offline: [laptop],
    });
    expect(projectListing(environments, [desktop], desktop).loading).toBe(true);
  });

  it("is settled once every shown machine has listed its projects", () => {
    expect(projectListing([at(desktop, "connected")], [laptop], undefined)).toEqual({
      loading: false,
      connected: true,
      offline: [],
    });
  });
});
