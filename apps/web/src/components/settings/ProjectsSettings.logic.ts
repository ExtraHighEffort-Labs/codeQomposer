import type { EnvironmentId } from "@t3tools/contracts";

const OPENING = new Set(["connecting", "reconnecting"]);

/**
 * Whether the shown machines have listed their projects. A connection opens before its projects
 * arrive, so a project missing while one is still listing may yet appear.
 */
export function projectListing(
  environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly connection: { readonly phase: string };
  }>,
  unsettled: ReadonlyArray<EnvironmentId>,
  machine: string | undefined,
) {
  const shown = environments.filter(
    (environment) => machine === undefined || environment.environmentId === machine,
  );
  return {
    loading: shown.some(
      ({ environmentId, connection }) =>
        OPENING.has(connection.phase) ||
        (connection.phase === "connected" && unsettled.includes(environmentId)),
    ),
    connected: shown.some(({ connection }) => connection.phase === "connected"),
    offline: shown
      .filter(
        ({ connection }) => connection.phase !== "connected" && !OPENING.has(connection.phase),
      )
      .map(({ environmentId }) => environmentId),
  };
}
