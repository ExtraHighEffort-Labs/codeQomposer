import * as Effect from "effect/Effect";
import { Argument, Command } from "effect/cli";

import { runHeavyCommand } from "../headroom/HeavyLeaseClient.ts";

/** Help and parsing for the command `binMain.ts` normally runs before the full CLI loads. */
export const heavyCommand = Command.make("heavy", {
  command: Argument.String("command").pipe(
    Argument.withDescription("Command to run, with its arguments. Put it after `--`."),
    Argument.variadic({ min: 1 }),
  ),
}).pipe(
  Command.withDescription(
    "Run a build, test or other heavy command from an agent session once this machine has room for it.",
  ),
  Command.withHandler(({ command }) =>
    Effect.promise(async () => {
      process.exitCode = await runHeavyCommand(["--", ...command]);
    }),
  ),
);
