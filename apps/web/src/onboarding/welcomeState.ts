import type { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import { onboardingProjectKey, parseOnboardingProjectKey } from "./projectImport.logic";

// Earlier selections stored the exact spelling returned by the scanner.
const storedProjectKey = Schema.String.pipe(
  Schema.decodeTo(Schema.String, {
    decode: SchemaGetter.transform((key) => {
      const parsed = parseOnboardingProjectKey(key);
      return parsed ? onboardingProjectKey(parsed.environmentId, parsed.path) : key;
    }),
    encode: SchemaGetter.passthrough(),
  }),
);

/**
 * A computer's project choices on the Welcome page. They are stored until setup finishes, so a
 * visit to Settings or an app restart during setup keeps them.
 */
export const WelcomeImportSelection = Schema.Struct({
  // Projects listed when the selection changed; projects found later get the defaults.
  knownKeys: Schema.Array(storedProjectKey),
  keys: Schema.Array(storedProjectKey),
  // Unchecking the main box also leaves out projects found later, until it is checked again.
  optedOut: Schema.Boolean,
});
export type WelcomeImportSelection = typeof WelcomeImportSelection.Type;

export const StoredWelcomeImportSelection = Schema.NullOr(WelcomeImportSelection);

export const welcomeImportSelectionKey = (environmentId: EnvironmentId) =>
  `t3code:welcome-import-selection:${environmentId}`;

/** One warning per computer, so a later import there replaces it and another computer's stays. */
export const welcomeImportToastId = (environmentId: EnvironmentId) =>
  `welcome-import:${environmentId}`;

/** The typed repository folder, kept per computer until setup finishes. */
export const welcomeFolderKey = (environmentId: EnvironmentId) =>
  `codeqomposer:welcome-folder:${environmentId}`;

export const legacyWelcomeFolderKey = (environmentId: EnvironmentId) =>
  `myharness:welcome-folder:${environmentId}`;
