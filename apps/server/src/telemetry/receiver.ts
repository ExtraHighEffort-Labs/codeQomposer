import * as Config from "effect/Config";

/**
 * Where usage events go. codeQomposer has no receiver built in, so this is null, and telemetry
 * stays off, until the host's environment names both a receiver and its key.
 */
export const telemetryReceiver = Config.all({
  host: Config.String("T3CODE_TELEMETRY_HOST").pipe(Config.withDefault("")),
  key: Config.String("T3CODE_TELEMETRY_KEY").pipe(Config.withDefault("")),
}).pipe(
  Config.map(({ host, key }) =>
    host.trim() === "" || key.trim() === "" ? null : { host: host.trim(), key: key.trim() },
  ),
);
