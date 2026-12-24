import { expect, it } from "vite-plus/test";
import { groupPostcard, postcardScene } from "./Postcard.logic";

// People learn a project by its picture: a different pick would repaint folders they know.
it("keeps every project on its scene, apart from its neighbors and its copy on another machine", () => {
  const keys = [
    "local:/projects/app1",
    "local:/projects/app2",
    "local:/projects/app3",
    "local:/projects/northwind",
    "desktop:/projects/orchard-bloom",
    "laptop:/projects/orchard-bloom",
  ];
  expect(Object.fromEntries(keys.map((key) => [key, postcardScene(key)]))).toEqual({
    "local:/projects/app1": "shop",
    "local:/projects/app2": "glasshouse",
    "local:/projects/app3": "pottery",
    "local:/projects/northwind": "fjord",
    "desktop:/projects/orchard-bloom": "shop",
    "laptop:/projects/orchard-bloom": "pottery",
  });
});

it("shares a member’s postcard until the primary checkout makes its own choice", () => {
  const illustration = { version: 1, artwork: { kind: "preset", scene: "shop" } } as const;
  const members = [{}, { illustration }];
  expect(groupPostcard({ memberProjects: members })).toEqual(illustration.artwork);
  expect(
    groupPostcard({
      memberProjects: members,
      illustration: { version: 1, artwork: { kind: "preset", scene: "pottery" } },
    }),
  ).toEqual({ kind: "preset", scene: "pottery" });
  expect(
    groupPostcard({ memberProjects: members, illustration: { version: 2, artwork: null } }),
  ).toBe(null);
  expect(groupPostcard({ memberProjects: [] })).toBe(null);
});
