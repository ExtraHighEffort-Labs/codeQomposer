const ACP_STDERR_TAIL_MAX_CHARS = 4_096;

const PAIRING_URL_PATTERN = /https?:\/\/[^\s]*\/pair#[^\s]*/gi;
const SIGN_IN_URL_PATTERN = /https?:\/\/accounts\.google\.com[^\s]*/gi;
const BEARER_TOKEN_PATTERN = /\bBearer\s+[A-Za-z0-9._\-+=/]+/gi;
const BASIC_AUTH_PATTERN = /\bAuthorization:\s*Basic\s+\S+/gi;
const API_KEY_HEADER_PATTERN = /\bx-api-key:\s*\S+/gi;
const SECRET_TOKEN_PATTERN =
  /\b(?:sk-[A-Za-z0-9][A-Za-z0-9_-]{7,}|gh[opsur]_[A-Za-z0-9]+|github_pat_\w+|xox[a-zA-Z]-[A-Za-z0-9-]+|xai-[A-Za-z0-9]{8,}|AIza[A-Za-z0-9_-]{20,}|(?:npm|hf)_[A-Za-z0-9]{8,}|eyJ[\w-]+\.[\w-]+\.[\w-]+|ya29\.[\w.-]+|1\/\/[\w-]{10,}|gl(?:pat|dt|rt|cbt|ptt|ft|oas|soat)-[\w.-]+|A[KS]IA[A-Z0-9]{12,})\b/g;
// Letters mixed with digits this long, and UUIDs, are more often a key than anything worth reading.
const OPAQUE_VALUE_PATTERN =
  /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|(?<![a-z0-9])(?=[a-z]*\d)(?=\d*[a-z])[a-z0-9]{16,}/gi;

const PASSWORD_NAME = String.raw`secret(?:[ _-]?key)?|passw(?:or)?d|passphrase|passcode`;
const TOKEN_NAME = String.raw`token|(?:api|access|private)[ _-]?key`;
const SECRET_NAME = `${PASSWORD_NAME}|${TOKEN_NAME}`;
const SECRET_FLAG = `--(?:[\\w-]*-)?(?:${SECRET_NAME})`;
const SECRET_VALUE = String.raw`(?!\\["'])[^\s"'\x60,;]*[^\s"'\x60,;.]`;
// What follows "Could not refresh the token:" is often the reason, or where to get a token.
const REASON = [
  "https?:",
  String.raw`\w+_(?:key|token|secret|password)\b`,
  String.raw`(?:access_denied|server_error|temporarily_unavailable|(?:interaction|consent|login)_required|unsupported_\w+|authorization_pending|slow_down)\b`,
  String.raw`(?:missing|expired|invalid|incorrect|required|undefined|revoked|rejected|refused|denied|unauthorized|forbidden)(?:_\w+)?\b`,
  String.raw`e(?:conn\w+|timedout|notfound|noent|acces|perm|hostunreach|ai_again)\b`,
  String.raw`[a-z]{1,15}[.:,]?[ \t]+\S`,
].join("|");

const assigned = (name: string, separator: string, value = SECRET_VALUE) =>
  new RegExp(
    String.raw`((?<!unexpected )(?:${name})(?:\\{0,4}["'\x60])?(?: (?:provided|supplied|given|received|used|value))*[ \t]*${separator})${value}`,
    "gi",
  );
const ASSIGNED_SECRET_PATTERNS = [
  assigned(SECRET_NAME, String.raw`[:=]\s*(\\{0,4}["'\x60])`, String.raw`(?:(?!\2)[^\n])+`),
  assigned(SECRET_NAME, String.raw`=[ \t]*`),
  assigned(
    PASSWORD_NAME,
    String.raw`:[ \t]*(?!https?:|(?:permission|access) denied\b|(?:file )?not found\b)`,
  ),
  assigned(TOKEN_NAME, String.raw`:[ \t]*(?=\S{6})(?!${REASON})`),
  assigned(SECRET_NAME, String.raw`(?:is|was)[ \t]+(?=\S{6})(?=\S*\d)`),
  // Agents repeat the command line they were started with; help text about a flag stays.
  assigned(SECRET_FLAG, String.raw`,?[ \t]+(["'])`, String.raw`(?:(?!\2)[^\n])+`),
  assigned(SECRET_FLAG, String.raw`[ \t]+(?=\S{5}|\S*\d)(?![-<[]|[a-z]{1,15}[.:,]?[ \t]+[a-z])`),
];
// Everything up to the last "@" before the path, because a password can hold one.
const URL_USER_PATTERN = /(:\/\/)[^\s/?#]+@/g;
// Sign-in links carry their device code or state here, and a link opens without it.
const URL_QUERY_OR_HASH_PATTERN = /(\bhttps?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi;
const DEVICE_CODE_PATTERN =
  /\b[A-Z0-9]{4}-[A-Z0-9]{4,5}\b|\b(?=[A-Z0-9]*[A-Z]\d+[A-Z])[A-Z0-9]{8,15}\b/g;
const SIGN_IN_CODE_PATTERN =
  /(\b(?:(?:enter|type|paste|copy|use)\b[^\n.:;]{0,40}?|(?:one-time|device|user|verification|confirmation|activation|access|security|pairing|login|sign-in|auth\w*|your|this) )(?<!(?:exit|error|status) )code\b(?: (?:is|below)\b)?(?::\s*|[^\w\n]*))([\w-]{4,})/gi;
// Web addresses are matched first so that a page such as example.com/home/help stays whole.
const HOME_FOLDER_PATTERN =
  /(\bhttps?:\/\/[^\s"'<>]+)|(?<![\w.~-])(?:[A-Z]:)?(?:[\\/]{1,4}[^\\/\s"'`:;,()[\]{}]+)*?[\\/]{1,4}(?:Users|home)[\\/]{1,4}[^\\/\s"'`:;,()[\]{}]+/gi;

/** Matches the folder with either separator, any letter case and a file URL's encoded spaces. */
const homePattern = (home: string) =>
  new RegExp(
    `${home
      .split(/[\\/]+/)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll(" ", "(?: |%20)"))
      .join("[\\\\/]{1,4}")}(?!\\w)`,
    "gi",
  );

export function appendAcpStderrTail(current: string, chunk: string): string {
  const next = `${current}${chunk}`;
  return next.length <= ACP_STDERR_TAIL_MAX_CHARS ? next : next.slice(-ACP_STDERR_TAIL_MAX_CHARS);
}

export function sanitizeAcpStderrExcerpt(
  text: string,
  homeDirectory: string,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  let result = text.replaceAll("\0", "");
  const homes = [environment.HOME, environment.USERPROFILE, homeDirectory]
    .map((value) => value?.replace(/[\\/]+$/, "") ?? "")
    .filter((value) => value.length > 1);
  for (const home of new Set(homes)) {
    result = result.replace(homePattern(home), "~");
  }
  result = result
    .replace(HOME_FOLDER_PATTERN, (_path, address?: string) => address ?? "~")
    .replace(PAIRING_URL_PATTERN, "[pairing-url]")
    .replace(SIGN_IN_URL_PATTERN, "[sign-in-url]")
    .replace(URL_USER_PATTERN, "$1")
    .replace(URL_QUERY_OR_HASH_PATTERN, "$1")
    .replace(BEARER_TOKEN_PATTERN, "Bearer [redacted]")
    .replace(BASIC_AUTH_PATTERN, "Authorization: Basic [redacted]")
    .replace(API_KEY_HEADER_PATTERN, "x-api-key: [redacted]")
    .replace(SECRET_TOKEN_PATTERN, "[redacted]");
  for (const pattern of ASSIGNED_SECRET_PATTERNS) {
    result = result.replace(pattern, "$1[redacted]");
  }
  return result
    .replace(OPAQUE_VALUE_PATTERN, "[redacted]")
    .replace(DEVICE_CODE_PATTERN, "[code]")
    .replace(SIGN_IN_CODE_PATTERN, (text, lead: string, code: string) =>
      /\d/.test(code) || code === code.toUpperCase() ? `${lead}[code]` : text,
    )
    .trim();
}
