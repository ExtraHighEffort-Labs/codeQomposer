import { sanitizeAcpStderrExcerpt } from "@t3tools/provider-acp/server/stderr";
import { graphemePrefix } from "@t3tools/shared/graphemes";
import * as Cause from "effect/Cause";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as EffectAcpErrors from "effect-acp/errors";
import * as NodeUtil from "node:util";

import * as AcpRegistrySupport from "./AcpRegistrySupport.ts";
import { copilotSignInHint } from "./copilotAcp.ts";

const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);
const isAcpError = Schema.is(EffectAcpErrors.AcpError);
const isAcpRegistryError = Schema.is(AcpRegistrySupport.AcpRegistryError);

const MAX_ERROR_MESSAGE_LENGTH = 500;
const MAX_PRINTED_LINES = 5;
const MAX_REQUEST_REASON_LENGTH = 4_096;

/** Text every connected client may see: without secrets, and without the RPC layers around it. */
const readableReason = (text: string): string =>
  sanitizeAcpStderrExcerpt(text, "")
    // vscode-jsonrpc puts one of these ahead of the reason for every layer an error passes through.
    .replace(/^.*\bRequest \S+ failed with message: /gmu, "")
    .replace(/ \(-32\d{3}\)(?=\s*$)/gmu, "");

export const appendDetail = (detail: string, reason: string): string => {
  let message = readableReason(reason).trim();
  if (message.length > MAX_ERROR_MESSAGE_LENGTH) {
    message = `${graphemePrefix(message, MAX_ERROR_MESSAGE_LENGTH).trimEnd()}…`;
  }
  if (message.length === 0) return detail;
  const trimmed = detail.trimEnd();
  const prefix = trimmed.endsWith(".") ? `${trimmed} ` : `${trimmed}. `;
  return `${prefix}${message}`;
};

const unwrapCause = (cause: unknown) => (Cause.isCause(cause) ? Cause.squash(cause) : cause);

export const requestError = (cause: unknown) => {
  const unwrapped = unwrapCause(cause);
  return isAcpRequestError(unwrapped) ? unwrapped : undefined;
};

// The connection drops the unreadable line, but V8's JSON error quotes the part around the problem.
const unreadableExcerpt = (cause: unknown): string => {
  const quoted =
    cause instanceof SyntaxError
      ? /, ((?:\.{3})?".*"(?:\.{3})?) is not valid JSON$/s.exec(cause.message)?.[1]
      : undefined;
  return quoted === undefined ? "" : sanitizeAcpStderrExcerpt(quoted, "");
};

// Around an uncaught error, Node prints the source it was thrown from and the error's properties.
// Of a long source line only the end is kept, without the file name above it.
const THROWN_FROM = /^(?:.*:\d+\n)?.*\n[ \t]*\^+[ \t]*$/gmu;
const PYTHON_FRAME = /^[ \t]*File ".*", line \d+.*\n(?:[ \t]{4}.*\n)*/gmu;
const REQUIRE_STACK = /^Require stack:\n(?:- .*(?:\n|$))+/gmu;
// "[ \t]" stays single: repeated, it matches an indented line in many ways and can take minutes.
const ERROR_PROPERTIES =
  /^(?:[ \t]+at .*|\[([\w.$]*(?:Error|Exception)\b[^:\n]*: .*)\]) \{\n((?:[ \t].*\n)*)(?:[}\]],?[ \t]*(.*))?/gmu;
// Frames, warnings and what Gemini CLI prints on every start never say why an agent stopped.
const UNHELPFUL_LINE =
  /^at .+(?:\)|>|:\d+:\d+)$|^Emitted '.+' event .*at:$|^Node\.js v\d\S*$|^\(node:\d+\) .*Warning: |^\(Use `node --trace-|^Loaded cached credentials\.?$|^Traceback \(most recent call last\):$/u;
const ERROR_LINE = /^(?:Uncaught )?[\w.$]*(?:Error|Exception|Rejection)\b[^:]{0,60}: /iu;
const MISSING_MODULE = /\bCannot find (?:module|package) |^ModuleNotFoundError: /iu;

/** The lines that can explain a failure, as the terminal would show them. */
const explainingLines = (output: string): ReadonlyArray<string> =>
  NodeUtil.stripVTControlCharacters(output)
    .replace(/(?<!\r)\r+\n/gu, "\n")
    .replace(PYTHON_FRAME, "")
    .replace(THROWN_FROM, "")
    .replace(REQUIRE_STACK, "")
    .replace(
      ERROR_PROPERTIES,
      (_printed, error: string | undefined, properties: string, after?: string) =>
        [
          error,
          ...Array.from(
            properties.matchAll(/\[cause\]: (.*)/gu),
            ([, cause]) => `caused by ${cause}`,
          ),
          after,
        ]
          .filter((line) => line !== undefined)
          .join("\n"),
    )
    .split("\n")
    .map((line) => line.trimEnd())
    // A carriage return inside a line redraws it, so only the text after the last one is visible.
    .map((line) => line.slice(line.lastIndexOf("\r") + 1).trim())
    .filter((line) => line.length > 0 && !UNHELPFUL_LINE.test(line));

export const lastPrintedLines = (output: string): string => {
  // Redacted before the cut below, which could leave the end of a secret without its start.
  const lines = explainingLines(readableReason(output));
  const error = lines.findLastIndex((line) => ERROR_LINE.test(line));
  if (error !== -1 && lines.length - error > MAX_PRINTED_LINES) {
    // An error says what failed, and the last lines often say why.
    return [lines[error], "…", ...lines.slice(1 - MAX_PRINTED_LINES)].join(" ");
  }
  const last = Math.max(0, lines.length - MAX_PRINTED_LINES);
  const first = error === -1 ? last : Math.min(error, last);
  const shown = lines.slice(first, first + MAX_PRINTED_LINES).join(" ");
  if (shown.length <= MAX_ERROR_MESSAGE_LENGTH) return shown;
  // An error states its reason first, so `appendDetail` cuts it at the end instead.
  if (error !== -1) return lines.slice(error, first + MAX_PRINTED_LINES).join(" ");
  let tail = shown.slice(-(MAX_ERROR_MESSAGE_LENGTH - 1));
  const firstCodeUnit = tail.charCodeAt(0);
  if (firstCodeUnit >= 0xdc00 && firstCodeUnit <= 0xdfff) {
    tail = tail.slice(1);
  }
  return `…${tail.trimStart()}`;
};

/** Whether an agent failed because a file or package it needs is not installed. */
export const isIncompleteInstallation = (error: EffectAcpErrors.AcpError): boolean => {
  switch (error._tag) {
    case "AcpRequestError":
      return MISSING_MODULE.test(requestReasons(error).join("\n"));
    case "AcpProcessExitedError":
      return MISSING_MODULE.test(
        explainingLines(error.stderr ?? "").findLast((line) => ERROR_LINE.test(line)) ?? "",
      );
    default:
      return false;
  }
};

// JSON-RPC leaves `data` open. The ACP SDKs put the reason there, as a string or as `details`.
const requestReasons = ({
  data,
  errorMessage,
}: EffectAcpErrors.AcpRequestError): ReadonlyArray<string> => {
  const details =
    typeof data === "string"
      ? data
      : Predicate.hasProperty(data, "details") && typeof data.details === "string"
        ? data.details
        : "";
  const [message = "", reason = ""] = [errorMessage, details].map((text) =>
    explainingLines(text.slice(0, MAX_REQUEST_REASON_LENGTH)).join("\n"),
  );
  return reason.length > 0 && /^internal error\.?$/iu.test(message) ? [reason] : [message, reason];
};

/** What the agent itself said about a failure. */
export const agentWords = (error: EffectAcpErrors.AcpError): string => {
  switch (error._tag) {
    case "AcpRequestError":
      return requestReasons(error).join("\n");
    case "AcpProcessExitedError":
      return explainingLines(error.stderr ?? "").join("\n");
    case "AcpTransportError":
      return error.detail || error.message;
    default:
      return error.message;
  }
};

const failureReasons = (cause: unknown): ReadonlyArray<string> => {
  const error = unwrapCause(cause);
  if (isAcpRegistryError(error)) return [error.detail];
  if (!isAcpError(error)) return [];
  const hint = copilotSignInHint(agentWords(error));
  if (hint !== undefined) return [hint];
  const advice = isIncompleteInstallation(error)
    ? "Its installation is incomplete. Reinstall it, then try again."
    : "";
  switch (error._tag) {
    case "AcpRequestError":
      return [advice, ...requestReasons(error)];
    case "AcpProcessExitedError": {
      const stopped =
        error.signal !== undefined
          ? `The agent was stopped by ${error.signal}.`
          : `The agent stopped${error.code === undefined ? "" : ` with exit code ${error.code}`}.`;
      return [stopped, advice, lastPrintedLines(error.stderr ?? "")];
    }
    case "AcpSpawnError": {
      const command = error.command?.split(/[\\/]/).at(-1);
      const missing =
        Predicate.hasProperty(error.cause, "reason") &&
        Predicate.isTagged(error.cause.reason, "NotFound");
      return [
        `The command${command ? ` "${command}"` : ""} ${missing ? "was not found" : "could not be started"}.`,
      ];
    }
    case "AcpProtocolParseError": {
      const excerpt = error.issueSummary ?? unreadableExcerpt(error.cause);
      return [
        `The agent printed something that isn't a valid reply${excerpt ? `: ${excerpt}` : "."}`,
      ];
    }
    case "AcpTransportError":
      return [
        error.detail?.includes("timed out")
          ? "The agent took too long to answer."
          : "The connection to the agent closed before it answered.",
      ];
    case "AcpInputStreamEndedError":
      return ["The connection to the agent closed before it answered."];
  }
};

export const formatFailureDetail = (detail: string, cause?: unknown): string =>
  failureReasons(cause).reduce(
    (text, reason) =>
      text.includes(readableReason(reason).trim()) ? text : appendDetail(text, reason),
    detail,
  );
