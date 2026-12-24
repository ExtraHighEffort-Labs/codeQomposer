export type ChangeGrouping = "feature" | "folder" | "flat";

export interface ChangeFile {
  readonly key: string;
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
  readonly feature: string;
  readonly test: boolean;
  readonly reviewed: boolean;
  readonly pending: boolean;
  readonly hasPins: boolean;
}
