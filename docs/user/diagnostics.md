# Maintenance, power, and diagnostics

Control how aggressively codeQomposer runs background checks, keep your computer awake while agents work, inspect server health, and analyze local trace files.

## Background activity and power

Configure in **Settings → Advanced** (per environment):

- **Background work → Background activity**: Choose **Balanced**, **Performance**, or **Battery saver**—or expand **Advanced** to customize pausing on host lock / low-power / battery, **Git fetch interval**, and provider health check intervals.
- **Background work → Keep awake while agents work**: Prevents the host OS from sleeping while an agent turn is running, or while a pull request watch waits on running checks to resume its thread.
- **Updates and restarts → Continue conversations after restarts**: Automatically resumes supported active threads after an update, crash, or reboot ([details](./updating.md#continue-conversations-after-restarts)).
- **Updates and restarts → Provider update checks**: Enables checking for newer provider CLIs and updated model catalogs.
- **Maintenance and storage → Artifacts and logs / Delete now**: Manage disk cleanup ([Storage cleanup](./project-settings.md#storage-cleanup)) and database compaction ([Reclaim database space](./background-service.md#reclaim-database-space)).
- **Labs → Delete old tool calls**: Keeps large databases small by permanently deleting old tool calls and their output. It is off by default ([what it deletes](./background-service.md#reclaim-database-space)).

## Machine warnings

When a machine is in trouble, the sidebar (or a pill at the bottom of the thread list on mobile) says so: **Low on memory** (this can happen before memory runs out), **Almost out of disk space** (where codeQomposer keeps its data and worktrees), **Machine overloaded** (work waiting for a CPU), or **Disk I/O waits** (some tasks are waiting for disk reads or writes). A machine that is merely busy shows nothing, and one notice covers several machines in trouble.

- On Linux the warning names the agents using the most memory or CPU, and you can force stop one there to free the machine for the rest. Their threads also show a warning icon.
- Hide the notice until the problem clears, for an hour, or until tomorrow (swipe the pill away on mobile). Hiding lasts only on that device, and a different problem always shows. The thread icons stay.
- A notice hidden until the problem clears shows again if the problem comes back, or if no device was connected to that machine for a while. A machine on an older version offers only the timed choices.

## Diagnostics view

Open **Settings → Advanced → Diagnostics** (select an environment) to inspect:

- Live server logs and recent failures
- Trace spans and CPU/memory resource history
- Running child processes (with controls to signal or stop them)
- **OpenTelemetry export** (OTLP HTTP endpoints; see [Export diagnostics](./telemetry.md#export-diagnostics-to-your-own-opentelemetry-receiver))

On mobile, startup crashes from the last 7 days are recorded under **Settings → Diagnostics** for bug reports.

## Inspect local trace files (`t3 trace`)

> **Not in the Windows beta:** codeQomposer installs [no `t3` command](./install.md#command-line).

Summarize latency, rates, interrupts, and failures from the server's rotated trace files directly from the host terminal:

```sh
t3 trace summary                    # Top 25 busiest spans
t3 trace summary --since 30m        # Spans ended in the last 30 minutes
t3 trace summary --since 2h --limit 50
```

Pass `--base-dir <path>` (or set `T3CODE_HOME`) for a non-default data directory.
