// Modified by codeQomposer contributors, 2026, from nexu-io/open-design@d135716. Changes: kept only the severity and finding types.
export type ArtifactLintSeverity = 'P0' | 'P1' | 'P2';

export interface ArtifactLintFinding {
  severity: ArtifactLintSeverity;
  /** Stable rule id, e.g. `purple-gradient`, `invented-metric`. */
  id: string;
  message: string;
  /** Actionable remediation, phrased for the generating agent. */
  fix: string;
  /** Offending excerpt when the rule can isolate one. */
  snippet?: string;
}
