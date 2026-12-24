import * as NodeModule from "node:module";

import type * as Keyring from "@napi-rs/keyring";

// The keyring is external to the CLI bundle; Node single-executables can load it from disk only with require.
const requireKeyring = NodeModule.createRequire(import.meta.url);
export const loadKeyring = () => requireKeyring("@napi-rs/keyring") as typeof Keyring;
