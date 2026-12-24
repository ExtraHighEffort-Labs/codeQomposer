/* oxlint-disable shadcn/no-unknown-classes -- Scoped styling lives in MachinePairing.css. */
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { PAIRING_CODE_LENGTH, type EnvironmentId } from "@t3tools/contracts";
import { T, Var, useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  BanIcon,
  CheckIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  ClipboardPasteIcon,
  EyeIcon,
  EyeOffIcon,
  HelpCircleIcon,
  LaptopIcon,
  Link2Icon,
  LoaderCircleIcon,
  LockIcon,
  MonitorIcon,
  QrCodeIcon,
  RefreshCwIcon,
  ScanLineIcon,
  ShieldCheckIcon,
  TicketIcon,
  TimerIcon,
  XIcon,
} from "lucide-react";
import { flushSync } from "react-dom";
import { type ClipboardEvent, type FormEvent, useEffect, useId, useRef, useState } from "react";

import { connectPairing as connectPairingAtom } from "~/connection/onboarding";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { useAtomCommand } from "../../state/use-atom-command";
import { MachineArt } from "./MachineArt";
import "./MachinePairing.css";
import {
  buildPairingPermissionRows,
  classifyPairingCredential,
  extractPairingLinkFields,
  extractSafeHostLabel,
  formatReviewExpiry,
  hasPairingCodeProblem,
  isQrScannerRuntimeSupported,
  parsePairingFields,
  redactPairingSecret,
  type PairingPermissionGrant,
  type PairingReviewInfo,
} from "./MachinePairing.logic";
import { reviewPairing } from "./pairingReview";
import type { MachineProps } from "./types";

type PairingPhase = "draft" | "reviewing" | "reviewed";
type FieldKey = "host" | "pairingCode";
type FieldErrors = Partial<Record<FieldKey, string | undefined>>;

interface ReviewedSnapshot {
  readonly environmentId: EnvironmentId;
  readonly host: string;
  readonly pairingCode: string;
  readonly review: PairingReviewInfo | null;
}

interface DetectedBarcode {
  readonly rawValue?: string;
}

interface BarcodeDetectorInstance {
  readonly detect: (source: ImageBitmapSource) => Promise<ReadonlyArray<DetectedBarcode>>;
}

interface BarcodeDetectorConstructor {
  new (options?: { readonly formats?: ReadonlyArray<string> }): BarcodeDetectorInstance;
  readonly getSupportedFormats?: () => Promise<ReadonlyArray<string>>;
}

function getBarcodeDetectorConstructor(): BarcodeDetectorConstructor | null {
  if (typeof window === "undefined") return null;
  const ctor = (window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor })
    .BarcodeDetector;
  return typeof ctor === "function" ? ctor : null;
}

function EyebrowTick() {
  return (
    <svg className="mc-pair-eye-tick" viewBox="0 0 10 10" aria-hidden="true">
      <path
        d="M1 1h3M1 1v3M9 9H6M9 9V6"
        stroke="var(--mc-accent)"
        strokeWidth="1.4"
        fill="none"
        strokeLinecap="round"
      />
      <circle cx="5" cy="5" r="1.2" fill="var(--mc-accent)" />
    </svg>
  );
}

function StageGridBackground() {
  const diagonals: Array<number> = [];
  for (let x = -960; x <= 2200; x += 68) {
    diagonals.push(x);
  }
  return (
    <svg
      className="mc-pair-stage-grid-bg"
      viewBox="0 0 1234 500"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <g stroke="currentColor" strokeWidth="0.9" opacity="0.72">
        {diagonals.map((x) => (
          <line key={`dr-${x}`} x1={x} y1={0} x2={x + 866} y2={500} />
        ))}
        {diagonals.map((x) => (
          <line key={`dl-${x}`} x1={x} y1={0} x2={x - 866} y2={500} />
        ))}
      </g>
    </svg>
  );
}

function CableBridge({ reviewedOk }: { readonly reviewedOk: boolean }) {
  const rightStroke = reviewedOk ? "var(--mc-accent)" : "var(--mc-amber)";
  return (
    <svg
      className="mc-pair-bridge-svg"
      viewBox="0 0 1178 44"
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      <path
        d="M 122 2 L 122 18 Q 122 26 132 26 L 440 26"
        fill="none"
        stroke="var(--mc-line)"
        strokeWidth="8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M 122 2 L 122 18 Q 122 26 132 26 L 440 26"
        fill="none"
        stroke="var(--mc-accent)"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <g transform="translate(440 16)">
        <rect
          x="0"
          y="0"
          width="36"
          height="20"
          rx="4"
          fill="var(--mc-ink)"
          stroke="var(--mc-accent)"
          strokeWidth="1.2"
        />
        <line x1="6" y1="10" x2="28" y2="10" stroke="var(--mc-soft)" strokeWidth="2" />
        <rect x="36" y="4" width="14" height="12" rx="1.5" fill="var(--mc-muted)" />
      </g>

      <line
        x1="504"
        y1="26"
        x2="674"
        y2="26"
        stroke="var(--mc-muted)"
        strokeWidth="1.5"
        strokeDasharray="3 7"
        opacity="0.7"
      />

      <g transform="translate(688 16)">
        <rect x="0" y="4" width="14" height="12" rx="1.5" fill="var(--mc-muted)" />
        <rect
          x="14"
          y="0"
          width="36"
          height="20"
          rx="4"
          fill="var(--mc-ink)"
          stroke={rightStroke}
          strokeWidth="1.2"
        />
        <line
          x1="22"
          y1="10"
          x2="44"
          y2="10"
          stroke={reviewedOk ? "var(--mc-soft)" : "var(--mc-warm)"}
          strokeWidth="2"
        />
      </g>
      <path
        d="M 738 26 L 1046 26 Q 1056 26 1056 18 L 1056 2"
        fill="none"
        stroke="var(--mc-line)"
        strokeWidth="8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M 738 26 L 1046 26 Q 1056 26 1056 18 L 1056 2"
        fill="none"
        stroke={rightStroke}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray={reviewedOk ? undefined : "7 6"}
      />
    </svg>
  );
}

export function MachinePairing(
  props: Pick<MachineProps, "onView"> & { readonly onPaired: (id: EnvironmentId) => void },
) {
  const { onPaired, onView } = props;
  const gt = useGT();
  const messages = useMessages();
  const connectPairing = useAtomCommand(connectPairingAtom, { reportFailure: false });

  const formId = useId();
  const hostInputId = `${formId}-host`;
  const codeInputId = `${formId}-pairingCode`;
  const trustInputId = `${formId}-trust`;
  const stageHeadingId = `${formId}-stage-title`;
  const tableCaptionId = `${formId}-perm-caption`;

  const hostInputRef = useRef<HTMLInputElement | null>(null);
  const codeInputRef = useRef<HTMLInputElement | null>(null);
  const trustInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const scanSessionRef = useRef(0);
  const flowSessionRef = useRef(0);
  const mountedRef = useRef(true);

  const [host, setHost] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [revealSecret, setRevealSecret] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [phase, setPhase] = useState<PairingPhase>("draft");
  const [reviewed, setReviewed] = useState<ReviewedSnapshot | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [pairError, setPairError] = useState<string | null>(null);
  const [trustConfirmed, setTrustConfirmed] = useState(false);
  const [trustError, setTrustError] = useState<string | null>(null);
  const [isPairing, setIsPairing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [clipboardError, setClipboardError] = useState<string | null>(null);

  const [qrSupported, setQrSupported] = useState<boolean>(() => isQrScannerRuntimeSupported());
  const [scannerActive, setScannerActive] = useState(false);
  const [scannerError, setScannerError] = useState<string | null>(null);

  const stopScanner = () => {
    scanSessionRef.current += 1;
    if (scanTimerRef.current !== null) {
      window.clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    const stream = mediaStreamRef.current;
    mediaStreamRef.current = null;
    if (stream !== null) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
    }
    if (videoRef.current !== null) {
      videoRef.current.srcObject = null;
    }
    if (mountedRef.current) {
      setScannerActive(false);
    }
  };

  const invalidateReview = () => {
    flowSessionRef.current += 1;
    setPhase("draft");
    setReviewed(null);
    setReviewError(null);
    setPairError(null);
    setTrustConfirmed(false);
    setTrustError(null);
  };

  const resetAndCancel = () => {
    stopScanner();
    flowSessionRef.current += 1;
    setHost("");
    setPairingCode("");
    setRevealSecret(false);
    setFieldErrors({});
    setPhase("draft");
    setReviewed(null);
    setReviewError(null);
    setPairError(null);
    setTrustConfirmed(false);
    setTrustError(null);
    setClipboardError(null);
    setScannerError(null);
    setStatusMessage(null);
    setIsPairing(false);
    onView("map");
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases active camera tracks and pending async callbacks on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      flowSessionRef.current += 1;
      scanSessionRef.current += 1;
      if (scanTimerRef.current !== null) {
        window.clearTimeout(scanTimerRef.current);
        scanTimerRef.current = null;
      }
      const stream = mediaStreamRef.current;
      mediaStreamRef.current = null;
      if (stream !== null) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
      }
      if (videoRef.current !== null) {
        videoRef.current.srcObject = null;
      }
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- maps Escape to stop an active camera scan or cancel pairing
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (scannerActive) {
        event.preventDefault();
        stopScanner();
        return;
      }
      if (!isPairing) {
        event.preventDefault();
        resetAndCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const applyExtractedLink = (nextHost: string, nextCode: string, source: "paste" | "qr") => {
    invalidateReview();
    setHost(nextHost);
    setPairingCode(nextCode);
    setRevealSecret(false);
    setFieldErrors({});
    setClipboardError(null);
    setScannerError(null);
    setStatusMessage(
      source === "qr"
        ? gt`QR code read. Review the invitation before pairing.`
        : gt`Pairing link loaded. Review the invitation before pairing.`,
    );
  };

  const pastePairingLink = (event: ClipboardEvent<HTMLInputElement>) => {
    const link = extractPairingLinkFields(event.clipboardData.getData("text/plain"));
    if (!link) return;
    event.preventDefault();
    applyExtractedLink(link.host, link.pairingCode, "paste");
  };

  const handleHostChange = (value: string) => {
    invalidateReview();
    setClipboardError(null);
    setHost(value);
    if (fieldErrors.host !== undefined) {
      setFieldErrors((current) => ({ ...current, host: undefined }));
    }
  };

  const handleCodeChange = (value: string) => {
    invalidateReview();
    setClipboardError(null);
    setPairingCode(value);
    if (!value.trim()) {
      setRevealSecret(false);
    }
    if (fieldErrors.pairingCode !== undefined) {
      setFieldErrors((current) => ({ ...current, pairingCode: undefined }));
    }
  };

  const handlePasteLink = async () => {
    setClipboardError(null);
    if (typeof navigator === "undefined" || typeof navigator.clipboard?.readText !== "function") {
      setClipboardError(
        gt`Clipboard access isn't available here. Paste directly into the address field.`,
      );
      hostInputRef.current?.focus();
      return;
    }
    try {
      const text = await navigator.clipboard.readText();
      if (!mountedRef.current) return;
      const trimmed = text.trim();
      if (!trimmed) {
        setClipboardError(gt`Clipboard is empty. Copy a pairing link from the host first.`);
        return;
      }
      const extracted = extractPairingLinkFields(trimmed);
      if (extracted !== null) {
        applyExtractedLink(extracted.host, extracted.pairingCode, "paste");
        return;
      }
      invalidateReview();
      setHost(trimmed);
      setStatusMessage(gt`Clipboard text placed in the address field.`);
    } catch {
      if (!mountedRef.current) return;
      setClipboardError(gt`Could not read the clipboard. Paste directly into the address field.`);
      hostInputRef.current?.focus();
    }
  };

  const handleStartScanner = async () => {
    setScannerError(null);
    setStatusMessage(null);
    const Detector = getBarcodeDetectorConstructor();
    if (
      Detector === null ||
      typeof navigator === "undefined" ||
      typeof navigator.mediaDevices?.getUserMedia !== "function"
    ) {
      setQrSupported(false);
      setScannerError(
        gt`Camera scanning isn't supported here. Paste a pairing link or type the details.`,
      );
      return;
    }

    stopScanner();
    const scanSession = scanSessionRef.current;

    try {
      if (typeof Detector.getSupportedFormats === "function") {
        const formats = await Detector.getSupportedFormats();
        if (scanSession !== scanSessionRef.current || !mountedRef.current) return;
        if (!formats.includes("qr_code")) {
          setQrSupported(false);
          setScannerError(
            gt`QR scanning isn't supported in this browser. Paste a pairing link or enter the details.`,
          );
          return;
        }
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });
      if (scanSession !== scanSessionRef.current || !mountedRef.current) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }

      mediaStreamRef.current = stream;
      setScannerActive(true);
      const video = videoRef.current;
      if (video !== null) {
        video.srcObject = stream;
        await video.play().catch(() => undefined);
      }
      if (scanSession !== scanSessionRef.current || !mountedRef.current) {
        stopScanner();
        return;
      }

      const detector = new Detector({ formats: ["qr_code"] });
      const scanFrame = async () => {
        if (scanSession !== scanSessionRef.current || !mountedRef.current) return;
        const currentVideo = videoRef.current;
        if (currentVideo !== null && currentVideo.readyState >= 2) {
          try {
            const barcodes = await detector.detect(currentVideo);
            if (scanSession !== scanSessionRef.current || !mountedRef.current) return;
            for (const barcode of barcodes) {
              const rawValue = barcode.rawValue?.trim() ?? "";
              if (!rawValue) continue;
              const extracted = extractPairingLinkFields(rawValue);
              if (extracted !== null) {
                stopScanner();
                applyExtractedLink(extracted.host, extracted.pairingCode, "qr");
                return;
              }
              setScannerError(
                gt`That QR code is not a pairing link. Scan a codeQomposer pairing code.`,
              );
            }
          } catch {
            if (scanSession !== scanSessionRef.current || !mountedRef.current) return;
          }
        }
        scanTimerRef.current = window.setTimeout(() => {
          void scanFrame();
        }, 250);
      };

      void scanFrame();
    } catch {
      stopScanner();
      if (!mountedRef.current) return;
      setScannerError(
        gt`Camera access was unavailable. Paste a pairing link or enter the address and code.`,
      );
    }
  };

  const handleReview = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (phase === "reviewing" || isPairing) return;

    const problems = hasPairingCodeProblem({ host, pairingCode }, messages);
    if (problems.host !== undefined || problems.pairingCode !== undefined) {
      setFieldErrors(problems);
      setReviewError(null);
      if (problems.host !== undefined) {
        hostInputRef.current?.focus();
      } else {
        codeInputRef.current?.focus();
      }
      return;
    }

    let parsed: { readonly host: string; readonly pairingCode: string };
    try {
      parsed = parsePairingFields({ host, pairingCode }, messages);
    } catch (error) {
      const rawMessage =
        error instanceof Error
          ? (thrownErrorMessage(error, messages) ?? error.message)
          : gt`Check the address and pairing code, then try again.`;
      setReviewError(redactPairingSecret(rawMessage, pairingCode));
      return;
    }

    stopScanner();
    const session = flowSessionRef.current + 1;
    flowSessionRef.current = session;

    setHost(parsed.host);
    setPairingCode(parsed.pairingCode);
    setFieldErrors({});
    setReviewError(null);
    setPairError(null);
    setTrustConfirmed(false);
    setTrustError(null);
    setPhase("reviewing");
    setStatusMessage(null);

    try {
      const { environmentId, review: info } = await reviewPairing({
        host: parsed.host,
        pairingCode: parsed.pairingCode,
      });
      if (!mountedRef.current || session !== flowSessionRef.current) return;
      setReviewed({
        environmentId,
        host: parsed.host,
        pairingCode: parsed.pairingCode,
        review: info,
      });
      setPhase("reviewed");
      setStatusMessage(
        info === null
          ? gt`Older host reached. Permissions could not be previewed before pairing.`
          : gt`Invitation reviewed for ${{ host: info.label }}. Confirm when ready to pair.`,
      );
    } catch (error) {
      if (!mountedRef.current || session !== flowSessionRef.current) return;
      const rawMessage =
        error instanceof Error
          ? (thrownErrorMessage(error, messages) ?? error.message)
          : gt`Could not review this invitation. Check the address and code, then try again.`;
      setPhase("draft");
      setReviewed(null);
      setReviewError(redactPairingSecret(rawMessage, parsed.pairingCode));
    }
  };

  const handleConfirmPair = async () => {
    if (phase !== "reviewed" || reviewed === null || isPairing) return;

    if (!trustConfirmed) {
      setTrustError(gt`Confirm that you trust this device before pairing.`);
      trustInputRef.current?.focus();
      return;
    }

    const session = flowSessionRef.current;
    setIsPairing(true);
    setPairError(null);
    setTrustError(null);

    let parsed: { readonly host: string; readonly pairingCode: string };
    try {
      parsed = parsePairingFields(
        { host: reviewed.host, pairingCode: reviewed.pairingCode },
        messages,
      );
    } catch (error) {
      const rawMessage =
        error instanceof Error
          ? (thrownErrorMessage(error, messages) ?? error.message)
          : gt`Check the address and pairing code, then try again.`;
      setPairError(redactPairingSecret(rawMessage, reviewed.pairingCode));
      setIsPairing(false);
      return;
    }

    const result = await connectPairing({
      host: parsed.host,
      pairingCode: parsed.pairingCode,
      reviewedEnvironmentId: reviewed.environmentId,
    });

    if (!mountedRef.current || session !== flowSessionRef.current) return;

    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        const rawMessage =
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : gt`Could not pair with this host. Check the code or create a new one.`;
        setPairError(redactPairingSecret(rawMessage, reviewed.pairingCode));
      }
      setIsPairing(false);
      return;
    }

    stopScanner();
    setHost("");
    setPairingCode("");
    setRevealSecret(false);
    setReviewed(null);
    setPhase("draft");
    setTrustConfirmed(false);
    setIsPairing(false);
    onPaired(result.value);
  };

  const credential = classifyPairingCredential(pairingCode);
  const isSecret = credential.kind === "secret";
  const hostDisplay = extractSafeHostLabel(host);
  const reviewInfo = phase === "reviewed" ? (reviewed?.review ?? null) : null;
  const targetHostName = reviewInfo?.label ?? hostDisplay ?? gt`New host`;
  const minute = useNowMinute();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const expiry =
    reviewInfo !== null && reviewed !== null
      ? formatReviewExpiry(reviewInfo.expiresAt, timestampFormat, Date.parse(`${minute}:00Z`))
      : null;
  const permissionRows = buildPairingPermissionRows(phase, reviewInfo);

  const hostErrorId = `${hostInputId}-error`;
  const hostHelpId = `${hostInputId}-help`;
  const codeErrorId = `${codeInputId}-error`;
  const codeHelpId = `${codeInputId}-help`;

  const hostDescribedBy =
    fieldErrors.host !== undefined ? `${hostHelpId} ${hostErrorId}` : hostHelpId;
  const codeDescribedBy =
    fieldErrors.pairingCode !== undefined ? `${codeHelpId} ${codeErrorId}` : codeHelpId;

  const grantDisplay = (grant: PairingPermissionGrant) => {
    switch (grant) {
      case "allowed":
        return { icon: CheckIcon, label: gt`Allowed`, className: "mc-pair-grant--allowed" };
      case "unknown":
        return { icon: HelpCircleIcon, label: gt`Unknown`, className: "mc-pair-grant--unknown" };
      case "off":
        return { icon: BanIcon, label: gt`Off`, className: "mc-pair-grant--off" };
      case "pending":
        return {
          icon: CircleDashedIcon,
          label: gt`Not checked`,
          className: "mc-pair-grant--pending",
        };
    }
  };

  const permissionRowCopy = (
    id: "projects" | "commands" | "manageAccess" | "otherMachines",
  ): { readonly title: string; readonly sub: string; readonly meaning: string } => {
    switch (id) {
      case "projects":
        return {
          title: gt`Projects`,
          sub: gt`On ${{ host: targetHostName }}`,
          meaning: gt`Open files, branches and previews`,
        };
      case "commands":
        return {
          title: gt`Running commands`,
          sub: gt`On ${{ host: targetHostName }}`,
          meaning: gt`Run scripts and terminal commands`,
        };
      case "manageAccess":
        return {
          title: gt`Manage access`,
          sub:
            reviewInfo !== null
              ? reviewInfo.admin
                ? gt`Admin invitation`
                : gt`Standard invitation`
              : gt`Depends on the invitation`,
          meaning: gt`See and revoke paired devices`,
        };
      case "otherMachines":
        return {
          title: gt`Other machines`,
          sub: gt`Separate environments`,
          meaning: gt`No extra access from this link`,
        };
    }
  };

  const cardStatusBadge = () => {
    if (phase === "reviewing") {
      return (
        <span className="mc-pair-status mc-pair-status--muted">
          <LoaderCircleIcon size={13} aria-hidden="true" />
          <T>Checking…</T>
        </span>
      );
    }
    if (phase === "reviewed") {
      if (reviewInfo !== null) {
        return (
          <span className="mc-pair-status mc-pair-status--accent">
            <CircleCheckIcon size={13} aria-hidden="true" />
            <T>Code matches</T>
          </span>
        );
      }
      return (
        <span className="mc-pair-status mc-pair-status--amber">
          <HelpCircleIcon size={13} aria-hidden="true" />
          <T>Older host</T>
        </span>
      );
    }
    if (reviewError !== null) {
      return (
        <span className="mc-pair-status mc-pair-status--red">
          <AlertTriangleIcon size={13} aria-hidden="true" />
          <T>Review failed</T>
        </span>
      );
    }
    return (
      <span className="mc-pair-status mc-pair-status--muted">
        <CircleDashedIcon size={13} aria-hidden="true" />
        <T>Not checked</T>
      </span>
    );
  };

  const codeSlotGroups = (() => {
    if (credential.kind === "secret") return [];
    const groups: Array<{
      readonly id: string;
      readonly showSeparator: boolean;
      readonly cells: Array<{ readonly id: string; readonly char: string }>;
    }> = [];
    let slot = 0;
    for (const group of credential.groups) {
      const start = slot;
      const cells = group.map((char) => {
        const id = `slot-${slot}`;
        slot += 1;
        return { id, char };
      });
      groups.push({ id: `group-${start}`, showSeparator: start > 0, cells });
    }
    return groups;
  })();

  const codeDisplay =
    credential.kind === "secret" ? (
      <div
        className="mc-pair-secret-mask"
        aria-label={gt`Masked secret, ${{ count: credential.length }} characters`}
      >
        <LockIcon size={14} aria-hidden="true" />
        <span aria-hidden="true">{credential.masked}</span>
        <span className="mc-pair-secret-meta">
          <T>
            <Var>{credential.length}</Var> chars
          </T>
        </span>
      </div>
    ) : (
      <div
        className="mc-pair-cells"
        aria-label={
          credential.kind === "empty"
            ? gt`No pairing code entered yet`
            : gt`Pairing code, ${{ count: credential.length }} of ${{ total: PAIRING_CODE_LENGTH }} characters entered`
        }
      >
        {codeSlotGroups.map((group) => (
          <span
            key={group.id}
            data-broadcast-private
            className="mc-pair-cell-group"
            aria-hidden="true"
          >
            {group.showSeparator ? <span className="mc-pair-cell-sep" /> : null}
            {group.cells.map((cell) => (
              <span
                key={cell.id}
                className={`mc-pair-cell${
                  cell.char === ""
                    ? " mc-pair-cell--empty"
                    : credential.kind === "code" && !credential.validAlphabet
                      ? " mc-pair-cell--warn"
                      : ""
                }`}
              >
                {cell.char || "·"}
              </span>
            ))}
          </span>
        ))}
      </div>
    );
  const rightReviewedOk = phase === "reviewed" && reviewInfo !== null;

  return (
    <>
      <section data-mc-stage className="mc-pair-stage" aria-labelledby={stageHeadingId}>
        <StageGridBackground />

        <div className="mc-pair-over">
          <h2 id={stageHeadingId} className="mc-pair-over-kicker">
            <T>Pairing review</T>
          </h2>
          <p className="mc-pair-over-sub">
            <T>Nothing connects until you confirm</T>
          </p>
        </div>

        <div className="mc-pair-stage-body">
          <div className="mc-pair-node">
            <div className="mc-pair-tag">
              <div className="mc-pair-tag-code">
                <T>Joining · Client</T>
              </div>
              <div className="mc-pair-tag-title">
                <LaptopIcon size={15} aria-hidden="true" />
                <span>
                  <T>This device</T>
                </span>
              </div>
              <div className="mc-pair-tag-sub">
                <T>Current app session</T>
              </div>
              <div className="mc-pair-tag-state">
                <span className="mc-pair-status mc-pair-status--muted">
                  <CircleDashedIcon size={12} aria-hidden="true" />
                  {isPairing ? <T>Pairing…</T> : <T>Not paired yet</T>}
                </span>
              </div>
            </div>
            <div className="mc-pair-art-frame">
              <div className="mc-pair-art-stage">
                <MachineArt kind="laptop" tone="active" />
              </div>
              <span className="mc-pair-etch" aria-hidden="true">
                <T>This device · Will join</T>
              </span>
            </div>
          </div>

          <div className="mc-pair-center">
            <div className="mc-pair-card">
              <div className="mc-pair-card-head">
                <TicketIcon size={15} aria-hidden="true" />
                <strong>
                  <T>One-use invitation</T>
                </strong>
                <span className="mc-pair-card-head-end">{cardStatusBadge()}</span>
              </div>

              <form
                id={formId}
                className="mc-pair-form"
                noValidate
                onSubmit={(event) => void handleReview(event)}
              >
                {phase === "reviewed" ? (
                  <div className="mc-pair-confirmation">
                    {codeDisplay}
                    <span className="mc-pair-origin">
                      <MonitorIcon size={14} aria-hidden="true" />
                      {hostDisplay}
                    </span>
                  </div>
                ) : (
                  <>
                    <div className="mc-pair-field">
                      <div className="mc-pair-label-row">
                        <label htmlFor={hostInputId} className="mc-pair-label">
                          <T>Host address or pairing link</T>
                        </label>
                      </div>
                      <div className="mc-pair-input-group">
                        <input
                          ref={hostInputRef}
                          id={hostInputId}
                          name="host"
                          type="text"
                          className="mc-pair-input"
                          value={host}
                          onPaste={pastePairingLink}
                          onChange={(event) => handleHostChange(event.target.value)}
                          placeholder="https://desktop.tail.ts.net"
                          disabled={phase === "reviewing" || isPairing}
                          autoComplete="off"
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          enterKeyHint="next"
                          aria-invalid={fieldErrors.host !== undefined ? "true" : "false"}
                          aria-describedby={hostDescribedBy}
                          required
                        />
                        <button
                          type="button"
                          data-mc-button=""
                          className="mc-pair-input-btn"
                          onClick={() => void handlePasteLink()}
                          disabled={phase === "reviewing" || isPairing}
                        >
                          <ClipboardPasteIcon size={14} aria-hidden="true" />
                          <T>Paste link</T>
                        </button>
                      </div>
                      <p id={hostHelpId} className="mc-pair-field-note">
                        <T>Paste a full pairing link to fill both fields automatically.</T>
                      </p>
                      {fieldErrors.host !== undefined ? (
                        <p id={hostErrorId} className="mc-pair-field-error">
                          {fieldErrors.host}
                        </p>
                      ) : null}
                      {clipboardError !== null ? (
                        <p role="alert" className="mc-pair-field-error">
                          {clipboardError}
                        </p>
                      ) : null}
                    </div>

                    <div className="mc-pair-field">
                      <div className="mc-pair-label-row">
                        <label htmlFor={codeInputId} className="mc-pair-label">
                          <T>Pairing code</T>
                        </label>
                        <span className="mc-pair-label-hint">
                          {isSecret
                            ? gt`${{ count: credential.length }} chars`
                            : gt`${{ count: PAIRING_CODE_LENGTH }}-character code`}
                        </span>
                      </div>
                      <div className="mc-pair-input-group">
                        <input
                          ref={codeInputRef}
                          id={codeInputId}
                          name="pairingCode"
                          data-broadcast-field
                          type={isSecret && !revealSecret ? "password" : "text"}
                          className="mc-pair-input"
                          value={pairingCode}
                          onPaste={pastePairingLink}
                          onChange={(event) => handleCodeChange(event.target.value)}
                          placeholder={gt`Enter pairing code`}
                          disabled={phase === "reviewing" || isPairing}
                          autoComplete="off"
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          enterKeyHint="done"
                          aria-invalid={fieldErrors.pairingCode !== undefined ? "true" : "false"}
                          aria-describedby={codeDescribedBy}
                          required
                        />
                        {isSecret ? (
                          <button
                            type="button"
                            data-mc-button=""
                            className="mc-pair-input-btn"
                            aria-pressed={revealSecret}
                            aria-label={revealSecret ? gt`Hide secret` : gt`Show secret`}
                            onClick={() => setRevealSecret((current) => !current)}
                            disabled={phase === "reviewing" || isPairing}
                          >
                            {revealSecret ? (
                              <EyeOffIcon size={14} aria-hidden="true" />
                            ) : (
                              <EyeIcon size={14} aria-hidden="true" />
                            )}
                            {revealSecret ? <T>Hide</T> : <T>Show</T>}
                          </button>
                        ) : null}
                      </div>
                      <p id={codeHelpId} className="mc-pair-field-note">
                        {isSecret ? (
                          <T>Long secrets stay masked unless you reveal them.</T>
                        ) : (
                          <T>Reviewing checks this code without using it up.</T>
                        )}
                      </p>
                      {fieldErrors.pairingCode !== undefined ? (
                        <p id={codeErrorId} className="mc-pair-field-error">
                          {fieldErrors.pairingCode}
                        </p>
                      ) : null}
                    </div>
                  </>
                )}
                <div className="mc-pair-card-foot">
                  <span
                    className={`mc-pair-card-meta${expiry?.expired ? " mc-pair-card-meta--amber" : ""}`}
                  >
                    <TimerIcon size={13} aria-hidden="true" />
                    {phase === "reviewed" ? (
                      expiry !== null ? (
                        expiry.expired ? (
                          <T>
                            Expired <Var>{expiry.label}</Var>
                          </T>
                        ) : (
                          <T>
                            Expires <Var>{expiry.label}</Var>
                          </T>
                        )
                      ) : (
                        <T>Expiry unknown on older host</T>
                      )
                    ) : (
                      <T>Code is only used when you click Pair devices</T>
                    )}
                  </span>

                  <div className="mc-pair-card-foot-actions">
                    {phase === "reviewed" ? (
                      <button type="submit" data-mc-button="ghost" disabled={isPairing}>
                        <RefreshCwIcon size={13} aria-hidden="true" />
                        <T>Check again</T>
                      </button>
                    ) : host.trim().length > 0 || pairingCode.trim().length > 0 ? (
                      <button
                        type="button"
                        data-mc-button="ghost"
                        disabled={phase === "reviewing" || isPairing}
                        onClick={() => {
                          invalidateReview();
                          setHost("");
                          setPairingCode("");
                          setRevealSecret(false);
                          setFieldErrors({});
                          setClipboardError(null);
                          hostInputRef.current?.focus();
                        }}
                      >
                        <T>Clear</T>
                      </button>
                    ) : null}
                  </div>
                </div>
              </form>
            </div>

            <div className="mc-pair-scan">
              <div
                className={`mc-pair-scan-media${scannerActive ? " mc-pair-scan-media--live" : ""}`}
              >
                {scannerActive ? (
                  <video
                    ref={videoRef}
                    className="mc-pair-video"
                    playsInline
                    muted
                    aria-label={gt`Camera preview for scanning a pairing QR code`}
                  />
                ) : qrSupported ? (
                  <ScanLineIcon size={34} aria-hidden="true" />
                ) : (
                  <QrCodeIcon size={34} aria-hidden="true" />
                )}
              </div>
              <div className="mc-pair-scan-copy">
                <strong>
                  <T>Or scan a QR code</T>
                </strong>
                <p>
                  {scannerActive ? (
                    <T>Point your camera at the pairing QR code shown on the host.</T>
                  ) : qrSupported ? (
                    <T>Use this device's camera only when you choose to start scanning.</T>
                  ) : (
                    <T>
                      Camera scanning isn't supported here. Paste a pairing link or enter the
                      address and code above.
                    </T>
                  )}
                </p>
                {scannerError !== null ? (
                  <p role="alert" className="mc-pair-scan-error">
                    {scannerError}
                  </p>
                ) : null}
                <div className="mc-pair-scan-actions">
                  {scannerActive ? (
                    <button type="button" data-mc-button="" onClick={stopScanner}>
                      <XIcon size={13} aria-hidden="true" />
                      <T>Stop camera</T>
                    </button>
                  ) : qrSupported ? (
                    <button
                      type="button"
                      data-mc-button=""
                      onClick={() => void handleStartScanner()}
                      disabled={phase === "reviewing" || isPairing}
                    >
                      <QrCodeIcon size={13} aria-hidden="true" />
                      <T>Scan QR code</T>
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          </div>

          <div className="mc-pair-node mc-pair-node-right">
            <div
              className={`mc-pair-tag${
                rightReviewedOk ? " mc-pair-tag--active" : " mc-pair-tag--invite"
              }`}
            >
              <div className="mc-pair-tag-code">
                {phase === "reviewed" ? (
                  reviewInfo !== null ? (
                    <T>Host · Reviewed</T>
                  ) : (
                    <T>Host · Older server</T>
                  )
                ) : (
                  <T>Host · Not reviewed</T>
                )}
              </div>
              <div className="mc-pair-tag-title">
                <MonitorIcon size={15} aria-hidden="true" />
                <span>{targetHostName}</span>
              </div>
              {hostDisplay !== null && reviewInfo !== null ? (
                <div className="mc-pair-tag-sub">{hostDisplay}</div>
              ) : null}
              <div className="mc-pair-tag-state">
                {phase === "reviewed" ? (
                  reviewInfo !== null ? (
                    <span className="mc-pair-status mc-pair-status--accent">
                      <ShieldCheckIcon size={12} aria-hidden="true" />
                      {reviewInfo.admin ? <T>Admin invitation</T> : <T>Standard invitation</T>}
                    </span>
                  ) : (
                    <span className="mc-pair-status mc-pair-status--amber">
                      <HelpCircleIcon size={12} aria-hidden="true" />
                      <T>Access unknown</T>
                    </span>
                  )
                ) : (
                  <span className="mc-pair-status mc-pair-status--amber">
                    <CircleDashedIcon size={12} aria-hidden="true" />
                    <T>Review to check access</T>
                  </span>
                )}
              </div>
            </div>
            <div className="mc-pair-art-frame">
              <div className="mc-pair-art-stage">
                <MachineArt kind="desktop" tone={rightReviewedOk ? "active" : "invite"} />
              </div>
              <span
                className={`mc-pair-etch${rightReviewedOk ? "" : " mc-pair-etch--amber"}`}
                aria-hidden="true"
              >
                {rightReviewedOk ? <T>Host · Reviewed</T> : <T>Host · Invitation</T>}
              </span>
            </div>
          </div>
        </div>

        <div className="mc-pair-bridge">
          <CableBridge reviewedOk={rightReviewedOk} />
        </div>

        <div role="status" aria-live="polite" className="mc-pair-sr-only">
          {statusMessage ?? ""}
        </div>
      </section>

      <section
        data-mc-deck
        className="mc-pair-deck"
        aria-label={gt`Pairing details and confirmation`}
      >
        <div className="mc-pair-col">
          <div className="mc-pair-eye">
            <EyebrowTick />
            <span>
              <T>One-use invitation</T>
            </span>
            <span className="mc-pair-eye-rule" aria-hidden="true" />
          </div>

          {codeDisplay}

          {phase === "reviewed" && reviewInfo !== null ? (
            <p className="mc-pair-code-state mc-pair-code-state--accent">
              <CircleCheckIcon size={14} aria-hidden="true" />
              <span>
                <T>
                  Reviewed with <Var>{reviewInfo.label}</Var>
                </T>
              </span>
            </p>
          ) : phase === "reviewed" ? (
            <p className="mc-pair-code-state mc-pair-code-state--amber">
              <HelpCircleIcon size={14} aria-hidden="true" />
              <span>
                <T>Older host did not return invitation details.</T>
              </span>
            </p>
          ) : reviewError !== null ? (
            <p className="mc-pair-code-state mc-pair-code-state--red">
              <AlertTriangleIcon size={14} aria-hidden="true" />
              <span>
                <T>Could not verify this invitation yet.</T>
              </span>
            </p>
          ) : credential.kind === "code" && credential.length > 0 && !credential.validAlphabet ? (
            <p className="mc-pair-code-state mc-pair-code-state--amber">
              <AlertTriangleIcon size={14} aria-hidden="true" />
              <span>
                <T>Check characters like 0, O, 1, or I.</T>
              </span>
            </p>
          ) : (
            <p className="mc-pair-code-state">
              <CircleDashedIcon size={14} aria-hidden="true" />
              <span>
                <T>Review the invitation before confirming.</T>
              </span>
            </p>
          )}

          <dl className="mc-pair-readout">
            <dt>
              <T>Host</T>
            </dt>
            <dd>
              <MonitorIcon size={13} aria-hidden="true" />
              <span>{targetHostName}</span>
            </dd>
            <dt>
              <T>Device</T>
            </dt>
            <dd>
              <LaptopIcon size={13} aria-hidden="true" />
              <span>
                <T>This device</T>
              </span>
            </dd>
          </dl>
        </div>

        <div className="mc-pair-col">
          <div className="mc-pair-eye">
            <EyebrowTick />
            <span>
              <T>What this device gets</T>
            </span>
            <span className="mc-pair-eye-rule" aria-hidden="true" />
            <span
              className={`mc-pair-eye-end${
                phase === "reviewed"
                  ? reviewInfo !== null
                    ? " mc-pair-eye-end--accent"
                    : " mc-pair-eye-end--amber"
                  : ""
              }`}
            >
              <LockIcon size={12} aria-hidden="true" />
              {phase === "reviewed" ? (
                reviewInfo !== null ? (
                  reviewInfo.admin ? (
                    <T>Admin invitation</T>
                  ) : (
                    <T>Standard invitation</T>
                  )
                ) : (
                  <T>Unknown access</T>
                )
              ) : (
                <T>Not reviewed</T>
              )}
            </span>
          </div>

          <div className="mc-pair-table-wrap">
            <table className="mc-pair-table" aria-labelledby={tableCaptionId}>
              <caption id={tableCaptionId} className="mc-pair-sr-only">
                <T>Permissions granted when pairing with this host</T>
              </caption>
              <colgroup>
                <col className="mc-pair-col-access" />
                <col className="mc-pair-col-meaning" />
                <col className="mc-pair-col-grant" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">
                    <T>Access</T>
                  </th>
                  <th scope="col">
                    <T>What it means</T>
                  </th>
                  <th scope="col">
                    <T>Grant</T>
                  </th>
                </tr>
              </thead>
              <tbody>
                {permissionRows.map((row) => {
                  const copy = permissionRowCopy(row.id);
                  const grant = grantDisplay(row.grant);
                  const GrantIcon = grant.icon;
                  return (
                    <tr
                      key={row.id}
                      className={row.id === "otherMachines" ? "mc-pair-row-muted" : undefined}
                    >
                      <th scope="row">
                        {copy.title}
                        <span className="mc-pair-row-sub">{copy.sub}</span>
                      </th>
                      <td>{copy.meaning}</td>
                      <td>
                        <span className={`mc-pair-grant ${grant.className}`}>
                          <GrantIcon size={13} aria-hidden="true" />
                          {grant.label}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="mc-pair-col mc-pair-col--confirm">
          <div className="mc-pair-eye">
            <EyebrowTick />
            <span>
              <T>Confirm</T>
            </span>
            <span className="mc-pair-eye-rule" aria-hidden="true" />
          </div>

          {phase === "reviewed" ? (
            <>
              {reviewInfo === null ? (
                <p className="mc-pair-notice">
                  <AlertTriangleIcon size={14} aria-hidden="true" />
                  <span>
                    <T>
                      This older host cannot preview permissions before pairing. Check the code on
                      the host before continuing.
                    </T>
                  </span>
                </p>
              ) : null}

              {expiry?.expired ? (
                <p className="mc-pair-notice">
                  <TimerIcon size={14} aria-hidden="true" />
                  <span>
                    <T>This invitation may have expired. Create a new link if pairing fails.</T>
                  </span>
                </p>
              ) : null}

              <div
                className={`mc-pair-trust${trustConfirmed ? " mc-pair-trust--checked" : ""}${
                  trustError !== null ? " mc-pair-trust--invalid" : ""
                }`}
              >
                <input
                  ref={trustInputRef}
                  id={trustInputId}
                  type="checkbox"
                  checked={trustConfirmed}
                  disabled={isPairing}
                  aria-invalid={trustError !== null ? "true" : "false"}
                  aria-describedby={trustError !== null ? `${trustInputId}-err` : undefined}
                  onChange={(event) => {
                    setTrustConfirmed(event.target.checked);
                    if (event.target.checked) {
                      setTrustError(null);
                    }
                  }}
                />
                <label htmlFor={trustInputId} className="mc-pair-trust-label">
                  <strong>
                    <T>Trusted personal device</T>
                  </strong>
                  <span>
                    {reviewInfo?.admin ? (
                      <T>
                        I trust this device to manage <Var>{targetHostName}</Var>
                      </T>
                    ) : (
                      <T>
                        I trust this device to connect to <Var>{targetHostName}</Var>
                      </T>
                    )}
                  </span>
                </label>
              </div>

              {trustError !== null ? (
                <p id={`${trustInputId}-err`} role="alert" className="mc-pair-alert">
                  <AlertTriangleIcon size={14} aria-hidden="true" />
                  <span>{trustError}</span>
                </p>
              ) : null}

              {pairError !== null ? (
                <p role="alert" className="mc-pair-alert">
                  <AlertTriangleIcon size={14} aria-hidden="true" />
                  <span>{pairError}</span>
                </p>
              ) : null}

              <div className="mc-pair-actions">
                <button
                  type="button"
                  data-mc-button="primary"
                  className="mc-pair-go"
                  disabled={isPairing}
                  onClick={() => void handleConfirmPair()}
                >
                  <Link2Icon size={15} aria-hidden="true" />
                  {isPairing ? gt`Pairing…` : gt`Pair devices`}
                </button>
                <div className="mc-pair-action-row">
                  <button
                    type="button"
                    data-mc-button=""
                    disabled={isPairing}
                    onClick={resetAndCancel}
                  >
                    <XIcon size={13} aria-hidden="true" />
                    <T>Cancel</T>
                  </button>
                  <button
                    type="button"
                    data-mc-button="ghost"
                    disabled={isPairing}
                    onClick={() => {
                      flushSync(invalidateReview);
                      hostInputRef.current?.focus();
                    }}
                  >
                    <T>Edit details</T>
                  </button>
                  <span className="mc-pair-kbd" aria-hidden="true">
                    Esc
                  </span>
                </div>
              </div>
            </>
          ) : (
            <>
              <p className="mc-pair-note">
                <ShieldCheckIcon size={15} aria-hidden="true" />
                <span>
                  <T>
                    Review checks the host and its permissions without consuming your one-use code.
                  </T>
                </span>
              </p>

              {reviewError !== null ? (
                <p role="alert" className="mc-pair-alert">
                  <AlertTriangleIcon size={14} aria-hidden="true" />
                  <span>{reviewError}</span>
                </p>
              ) : null}

              <div className="mc-pair-actions">
                <button
                  type="submit"
                  form={formId}
                  data-mc-button="primary"
                  className="mc-pair-go"
                  disabled={phase === "reviewing" || isPairing}
                >
                  <ShieldCheckIcon size={15} aria-hidden="true" />
                  {phase === "reviewing" ? gt`Reviewing…` : gt`Review invitation`}
                </button>
                <div className="mc-pair-action-row">
                  <button
                    type="button"
                    data-mc-button=""
                    disabled={isPairing}
                    onClick={resetAndCancel}
                  >
                    <XIcon size={13} aria-hidden="true" />
                    <T>Cancel</T>
                  </button>
                  <span className="mc-pair-kbd" aria-hidden="true">
                    Esc
                  </span>
                </div>
              </div>
            </>
          )}
        </div>
      </section>
    </>
  );
}
