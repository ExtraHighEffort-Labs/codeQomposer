export const DEFAULT_DESKTOP_BACKEND_PORT = 3773;
// T3 Code keeps 3773, so both apps can run side by side.
export const CODEQOMPOSER_DESKTOP_BACKEND_PORT = 3873;

const PORTS_TRIED = 20;

/**
 * Whether an earlier codeQomposer desktop backend may have listened on `port`. Each start takes the
 * first free port from its default up, and versions before 0.2.1 started at T3 Code's default.
 */
export const mayBeEarlierBackendPort = (port: number): boolean =>
  [DEFAULT_DESKTOP_BACKEND_PORT, CODEQOMPOSER_DESKTOP_BACKEND_PORT].some(
    (first) => port >= first && port < first + PORTS_TRIED,
  );
