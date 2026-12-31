const SECRET_KEY_PATTERN =
  "access[_-]?token|api[_-]?key|auth(?:orization)?|bearer|client[_-]?secret|cookie|credential|password|private[_-]?key|refresh[_-]?token|secret|session|token|x-api-key";
const JSON_SECRET_REGEX = new RegExp(
  `(["'][\\w-]*(?:${SECRET_KEY_PATTERN})["']\\s*:\\s*["'])[^"']*(["'])`,
  "giu",
);
const KV_SECRET_REGEX = new RegExp(
  `((?<![\\w-])[\\w-]*(?:${SECRET_KEY_PATTERN})\\b\\s*[:=]\\s*)(?:"[^"]*"|'[^']*'|[^\\s,;]+)`,
  "giu",
);
const KNOWN_TOKEN_REGEX =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/gu;

export function redactMcpSecrets(value: string): string {
  return value
    .replace(/\b(Bearer|Basic)\s+[^\s,;]+/giu, "$1 [REDACTED]")
    .replace(JSON_SECRET_REGEX, "$1[REDACTED]$2")
    .replace(KV_SECRET_REGEX, "$1[REDACTED]")
    .replace(KNOWN_TOKEN_REGEX, "[REDACTED]");
}
