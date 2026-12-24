import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isNetworkPath } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

// The folder is data, never part of the command or script.
const windowsPicker = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$dialog = [System.Windows.Forms.FolderBrowserDialog]::new()
try {
  if ($dialog.PSObject.Properties['InitialDirectory']) {
    $dialog.InitialDirectory = $env:T3_FOLDER_START
  } else {
    $dialog.SelectedPath = $env:T3_FOLDER_START
  }
  if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::Write($dialog.SelectedPath)
  }
} finally { $dialog.Dispose() }
`;

const macPicker = `
try
  return POSIX path of (choose folder default location (POSIX file (system attribute "T3_FOLDER_START")))
on error number -128
  return ""
end try
`;

class FolderDialogError extends Schema.TaggedError<FolderDialogError>()("FolderDialogError", {
  cause: Schema.optional(Schema.Defect()),
}) {}

export class ProjectFolderDialog extends Context.Service<
  ProjectFolderDialog,
  {
    readonly pick: (initialPath: string | null) => Effect.Effect<string | null, FolderDialogError>;
  }
>()("t3/project/ProjectFolderDialog") {}

const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const environment = yield* HostProcess.Environment;
  const gate = yield* Semaphore.make(1);
  const pick = Effect.fn("ProjectFolderDialog.pick")(
    function* (initialPath: string | null) {
      const expanded = expandHomePath(initialPath ?? "", home);
      const candidate =
        path.isAbsolute(expanded) && !isNetworkPath(expanded) ? path.normalize(expanded) : home;
      const isFolder = yield* fs.stat(candidate).pipe(
        Effect.map((stat) => stat.type === "Directory"),
        Effect.orElseSucceed(() => false),
      );
      const start = isFolder ? candidate : home;
      const options = {
        env: { ...environment, T3_FOLDER_START: start },
        stdin: "ignore",
        stderr: "ignore",
        windowsHide: true,
        cwd: home,
      } as const;
      let command;
      if (platform === "win32") {
        const modern =
          environment.ProgramFiles &&
          path.join(environment.ProgramFiles, "PowerShell", "7", "pwsh.exe");
        const store =
          environment.LOCALAPPDATA &&
          path.join(environment.LOCALAPPDATA, "Microsoft", "WindowsApps", "pwsh.exe");
        const exe =
          modern && (yield* fs.exists(modern))
            ? modern
            : store && (yield* fs.exists(store))
              ? store
              : path.join(
                  environment.SystemRoot ?? "C:\\Windows",
                  "System32",
                  "WindowsPowerShell",
                  "v1.0",
                  "powershell.exe",
                );
        command = ChildProcess.make(
          exe,
          ["-NoLogo", "-NoProfile", "-NonInteractive", "-Sta", "-Command", windowsPicker],
          options,
        );
      } else if (platform === "darwin") {
        command = ChildProcess.make("/usr/bin/osascript", ["-e", macPicker], options);
      } else if (platform === "linux" && (environment.DISPLAY || environment.WAYLAND_DISPLAY)) {
        command = ChildProcess.make(
          "/usr/bin/zenity",
          ["--file-selection", "--directory", "--filename=" + path.join(start, "./")],
          options,
        );
      } else {
        return yield* new FolderDialogError({});
      }
      const child = yield* spawner.spawn(command);
      const [stdout, code] = yield* Effect.all(
        [child.stdout.pipe(Stream.decodeText(), Stream.mkString), child.exitCode],
        { concurrency: 2 },
      );
      if (platform === "linux" && code === 1) return null;
      if (code !== 0) return yield* new FolderDialogError({});
      const selected = stdout.replace(/\r?\n$/, "");
      if (!selected) return null;
      if (!path.isAbsolute(selected)) return yield* new FolderDialogError({});
      return path.normalize(selected);
    },
    Effect.scoped,
    Effect.timeout("10 minutes"),
    gate.withPermitsIfAvailable(1),
    Effect.flatMap((result) => Effect.fromOption(result)),
    Effect.mapError((cause) => new FolderDialogError({ cause })),
  );
  return ProjectFolderDialog.of({ pick });
});

export const layer = Layer.effect(ProjectFolderDialog, make);
