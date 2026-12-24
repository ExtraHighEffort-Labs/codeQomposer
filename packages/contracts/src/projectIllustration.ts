import * as Schema from "effect/Schema";
import { ProjectId } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

// Draw from bounded filled paths only. No XML, references, CSS, animation or external assets.
function validPath(d: string) {
  if (!/^M[\d\s.,+\-MLHVQCTSZmlhvqctsz]+$/.test(d)) return false;
  const groups = d.match(/[a-z][^a-z]*/gi);
  const arity: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, Q: 4, C: 6, T: 2, S: 4, Z: 0 };
  return (
    groups?.every((part) => {
      const n = arity[part.charAt(0).toUpperCase()];
      const values = part.slice(1).trim();
      if (n === 0) return !values;
      if (!values || !n || /(^,|,\s*,|,$)/.test(values)) return false;
      const numbers = values.split(/[\s,]+|(?=[+-])/);
      return (
        numbers.length % n === 0 && numbers.every((v) => v !== "" && Math.abs(Number(v)) <= 512)
      );
    }) ?? false
  );
}

const ProjectPath = Schema.Struct({
  ink: Schema.Literals([
    "ink",
    "shade",
    "leaf",
    "mist",
    "paper",
    "sun",
    "glow",
    "clay",
    "brick",
    "water",
    "sky",
  ]),
  d: Schema.String.check(
    Schema.isMaxLength(900),
    Schema.makeFilter(validPath, {
      message: "Use SVG M, L, H, V, Q, T, C, S and Z commands with simple coordinates.",
    }),
  ),
});

export const PostcardDrawing = Schema.Struct({
  palette: Schema.Literals(["alpine", "apricot", "harbor", "lilac"]),
  paths: Schema.Array(ProjectPath).check(Schema.isMinLength(3), Schema.isMaxLength(44)),
}).check(
  Schema.makeFilter(
    ({ paths }) => paths.reduce((count, path) => count + path.d.length, 0) <= 6000,
    { message: "Use at most 6000 path characters." },
  ),
);
export type PostcardDrawing = typeof PostcardDrawing.Type;

export const PostcardScene = Schema.Literals(["shop", "glasshouse", "pottery", "fjord"]);
export const ProjectArtwork = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("preset"), scene: PostcardScene }),
  Schema.Struct({ kind: Schema.Literal("drawing"), drawing: PostcardDrawing }),
]);
export type ProjectArtwork = typeof ProjectArtwork.Type;
export const ProjectIllustration = Schema.Struct({
  version: Schema.Int.check(Schema.isGreaterThan(0)),
  artwork: Schema.NullOr(ProjectArtwork),
});
export type ProjectIllustration = typeof ProjectIllustration.Type;
export const IllustrationChange = Schema.Struct({
  expectedVersion: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  artwork: Schema.NullOr(ProjectArtwork),
});
export type IllustrationChange = typeof IllustrationChange.Type;
export const ProjectIllustrationRequest = Schema.Struct({
  projectId: ProjectId,
  modelSelection: ModelSelection,
  direction: Schema.String.check(Schema.isMaxLength(500)),
});
export class ProjectIllustrationError extends Schema.TaggedError<ProjectIllustrationError>()(
  "ProjectIllustrationError",
  { detail: Schema.String },
) {
  override get message() {
    return this.detail;
  }
}
