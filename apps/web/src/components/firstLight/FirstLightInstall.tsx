/* oxlint-disable shadcn/no-unknown-classes -- The same stylesheet runs offline in the Windows installer. */
import { useGT } from "gt-react";
import { Check, Download, FolderOpen, TriangleAlert } from "lucide-react";
import { Fragment, useId, useState } from "react";

import type { SetupChoice, SetupInfo } from "./firstLightTypes";
import {
  formatBytes,
  resolveInstallReadiness,
  splitLocationLabel,
} from "./FirstLightInstall.logic";
import "./FirstLightInstall.css";

export function FirstLightInstall({
  info,
  onChangeLocation,
  onInstall,
  onCancel,
  busy,
}: {
  readonly info: SetupInfo;
  readonly onChangeLocation: () => void;
  readonly onInstall: (choice: SetupChoice) => void;
  readonly onCancel: () => void;
  readonly busy: boolean;
}) {
  const gt = useGT();
  const id = useId();
  const [startMenu, setStartMenu] = useState(info.startMenu);
  const [desktop, setDesktop] = useState(info.desktop);

  const version = info.version.trim();
  const machine = info.machine.trim();
  const user = info.user.trim();
  const directory = info.location.directory.trim();
  const label = info.location.label.trim() || directory;
  const base = info.location.base.trim();

  const readiness = resolveInstallReadiness({
    directory: info.location.directory,
    verified: info.verified,
    checksumsPresent: info.checksumsPresent,
    sha256: info.sha256,
    freeBytes: info.location.freeBytes,
    installedBytes: info.installedBytes,
  });

  const downloadLabel = info.downloadBytes > 0 ? formatBytes(info.downloadBytes) : null;
  const installedLabel = info.installedBytes > 0 ? formatBytes(info.installedBytes) : null;
  const freeLabel = info.location.freeBytes !== null ? formatBytes(info.location.freeBytes) : null;
  const locationLines = splitLocationLabel(label);

  const spaceText =
    readiness.space === "enough" && freeLabel !== null
      ? gt`${{ size: freeLabel }} available`
      : readiness.space === "insufficient" && freeLabel !== null && installedLabel !== null
        ? gt`${{ size: freeLabel }} available (needs ${{ needed: installedLabel }})`
        : gt`Free space unavailable`;

  const blockerParts: string[] = [];
  if (readiness.checksum === "no-file") {
    blockerParts.push(gt`Install is off until SHA256SUMS.txt is beside this installer.`);
  } else if (readiness.checksum === "unverified") {
    blockerParts.push(gt`Install is off because SHA256SUMS.txt does not match this installer.`);
  } else if (readiness.checksum === "missing") {
    blockerParts.push(gt`Could not verify SHA-256 against SHA256SUMS.txt.`);
  }
  if (readiness.space === "insufficient") {
    blockerParts.push(
      info.location.fixed
        ? gt`Not enough space at this location.`
        : gt`Not enough space here. Choose another folder.`,
    );
  } else if (readiness.space === "unknown") {
    blockerParts.push(gt`Available space could not be checked.`);
  }
  if (!readiness.hasDirectory) {
    blockerParts.push(gt`Choose an installation folder.`);
  }
  const blockerHint = blockerParts.join(" ");

  const installer = `codeQomposer-Setup-${version}-x64.exe`;
  const checksumFix =
    readiness.checksum === "no-file"
      ? gt`Download SHA256SUMS.txt from the same release as this installer. Put it in the same folder as ${{ installer }}, then close and reopen Setup.`
      : readiness.checksum === "unverified"
        ? gt`SHA256SUMS.txt is here, but it does not match this installer. Download both files again from the same release into one folder, then reopen Setup from there.`
        : null;

  const shortcutsLabelId = `${id}-shortcuts`;
  const fixedNoteId = `${id}-fixed`;
  const hintId = `${id}-hint`;
  const checksumFixId = `${id}-checksum-fix`;
  const headingId = `${id}-heading`;

  const installDisabled = busy || !readiness.canInstall;

  return (
    <>
      <main className="ap-main" aria-labelledby={headingId} aria-busy={busy || undefined}>
        <header className="ap-head">
          <p className="ap-kick">
            {version
              ? gt`Public beta ${{ version }} for Windows x64`
              : gt`Public beta for Windows x64`}
          </p>
          <h1 id={headingId} className="ap-h">
            {gt`Review before you install`}
          </h1>
          <p className="ap-lede">
            {machine
              ? gt`Choose the folder and shortcuts you want on ${{ machine }}.`
              : gt`Choose the folder and shortcuts you want on this PC.`}
          </p>
        </header>

        <div className="ap-p1grid">
          <div className="ap-form">
            <div className="ap-row">
              <span className="ap-lab">{gt`Install for`}</span>
              <div className="ap-ctl">
                <p className="ap-val">{user ? gt`Only me, ${{ user }}` : gt`Only me`}</p>
                <p className="ap-sub">{gt`Current Windows user only.`}</p>
              </div>
            </div>

            <div className="ap-row">
              <span className="ap-lab">{gt`Location`}</span>
              <div className="ap-ctl">
                <div className="ap-field">
                  <FolderOpen size={16} strokeWidth={1.7} aria-hidden="true" />
                  <span className="ap-mono">
                    {locationLines.length > 0
                      ? locationLines.map((line, index) => (
                          <Fragment key={line.offset}>
                            {index > 0 ? <br /> : null}
                            {line.text}
                          </Fragment>
                        ))
                      : gt`No folder selected`}
                    {directory && directory !== label ? (
                      <span className="ap-p1-sr"> ({directory})</span>
                    ) : null}
                  </span>
                  <button
                    type="button"
                    className="ap-mini"
                    disabled={busy || info.location.fixed}
                    aria-label={gt`Change install location`}
                    aria-describedby={info.location.fixed ? fixedNoteId : undefined}
                    onClick={onChangeLocation}
                  >
                    {gt`Change`}
                  </button>
                </div>
                <p className="ap-sub">
                  {base ? (
                    <>
                      <span className="ap-mono ap-s12">{base}</span>
                      {" \u00b7 "}
                    </>
                  ) : null}
                  <span className={readiness.space === "enough" ? undefined : "ap-p1-space-warn"}>
                    {spaceText}
                  </span>
                </p>
                {info.location.fixed ? (
                  <p id={fixedNoteId} className="ap-sub">
                    {gt`This installation folder cannot be changed.`}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="ap-row">
              <span id={shortcutsLabelId} className="ap-lab">
                {gt`Shortcuts`}
              </span>
              <div className="ap-ctl ap-opts" role="group" aria-labelledby={shortcutsLabelId}>
                <label className={busy ? "ap-opt ap-p1-opt-disabled" : "ap-opt"}>
                  <input
                    type="checkbox"
                    className="ap-p1-cb"
                    checked={startMenu}
                    disabled={busy}
                    onChange={(event) => setStartMenu(event.target.checked)}
                  />
                  <span className={startMenu ? "ap-check ap-on" : "ap-check"} aria-hidden="true">
                    {startMenu ? <Check size={12} strokeWidth={2.6} aria-hidden="true" /> : null}
                  </span>
                  <span>{gt`Start menu`}</span>
                </label>
                <label className={busy ? "ap-opt ap-p1-opt-disabled" : "ap-opt"}>
                  <input
                    type="checkbox"
                    className="ap-p1-cb"
                    checked={desktop}
                    disabled={busy}
                    onChange={(event) => setDesktop(event.target.checked)}
                  />
                  <span className={desktop ? "ap-check ap-on" : "ap-check"} aria-hidden="true">
                    {desktop ? <Check size={12} strokeWidth={2.6} aria-hidden="true" /> : null}
                  </span>
                  <span>{gt`Desktop`}</span>
                </label>
              </div>
            </div>
          </div>

          <aside className="ap-slip ap-receipt" aria-label={gt`Download check`}>
            <p className="ap-sliph">{gt`Download check`}</p>
            <dl className="ap-dl">
              <div>
                <dt>{gt`Download`}</dt>
                <dd>{downloadLabel ?? gt`Unavailable`}</dd>
              </div>
              <div>
                <dt>{gt`Installed`}</dt>
                <dd>{installedLabel ?? gt`Unavailable`}</dd>
              </div>
              <div>
                <dt>{gt`SHA-256`}</dt>
                <dd className={readiness.checksum === "verified" ? "ap-good" : "ap-p1-bad"}>
                  {readiness.checksum === "verified"
                    ? gt`Matched`
                    : readiness.checksum === "missing"
                      ? gt`Unavailable`
                      : gt`Not verified`}
                </dd>
              </div>
            </dl>
            <div className="ap-hash">
              {readiness.hashLines ? (
                readiness.hashLines.map((line) => <span key={line.offset}>{line.text}</span>)
              ) : (
                <span className="ap-p1-hash-empty">{gt`No SHA-256 digest available.`}</span>
              )}
            </div>
            {readiness.checksum === "verified" ? (
              <span className="ap-stamp">
                <Check size={12} strokeWidth={2.6} aria-hidden="true" />
                {gt`Verified copy`}
              </span>
            ) : (
              <span className="ap-stamp ap-p1-stamp-warn">
                <TriangleAlert size={12} strokeWidth={2.4} aria-hidden="true" />
                {gt`Not verified`}
              </span>
            )}
            {checksumFix ? (
              <p id={checksumFixId} className="ap-p1-fix">
                {checksumFix}
              </p>
            ) : null}
          </aside>
        </div>
      </main>

      <footer className="ap-foot">
        <div className="ap-footl">
          <button type="button" className="ap-btn ap-ghost" disabled={busy} onClick={onCancel}>
            {gt`Cancel`}
          </button>
        </div>
        <div className="ap-footr">
          {blockerHint ? (
            <p id={hintId} className="ap-hint ap-p1-hint" role="status">
              <TriangleAlert
                size={15}
                strokeWidth={1.8}
                className="ap-p1-hint-icon"
                aria-hidden="true"
              />
              <span>{blockerHint}</span>
            </p>
          ) : null}
          <button
            type="button"
            className="ap-btn ap-pri"
            disabled={installDisabled}
            aria-describedby={
              [blockerHint ? hintId : null, checksumFix ? checksumFixId : null]
                .filter(Boolean)
                .join(" ") || undefined
            }
            onClick={() => {
              if (installDisabled) return;
              onInstall({
                directory: info.location.directory,
                startMenu,
                desktop,
              });
            }}
          >
            <Download size={16} strokeWidth={1.8} aria-hidden="true" />
            <span>{gt`Install`}</span>
          </button>
        </div>
      </footer>
    </>
  );
}
