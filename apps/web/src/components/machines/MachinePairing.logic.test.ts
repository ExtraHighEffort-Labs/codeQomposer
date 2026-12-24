import { EnvironmentId, PAIRING_CODE_LENGTH } from "@t3tools/contracts";
import { assert, describe, expect, it, vi } from "vite-plus/test";

import {
  buildPairingPermissionRows,
  classifyPairingCredential,
  extractPairingLinkFields,
  extractSafeHostLabel,
  formatReviewExpiry,
  hasPairingCodeProblem,
  parsePairingFields,
  redactPairingSecret,
} from "./MachinePairing.logic";

function withWindowOrigin<T>(origin: string, run: () => T): T {
  vi.stubGlobal("window", { location: { origin } });
  try {
    return run();
  } finally {
    vi.unstubAllGlobals();
  }
}

describe("extractPairingLinkFields and parsePairingFields", () => {
  it("extracts host and token from direct, hosted, and t3code://pair links", () => {
    withWindowOrigin("https://app.example.test", () => {
      const direct = "https://desktop.tail.ts.net:8443/pair#token=Q8RZ-3NWD-5KTC";
      expect(extractPairingLinkFields(direct)).toEqual({
        host: "https://desktop.tail.ts.net:8443",
        pairingCode: "Q8RZ-3NWD-5KTC",
      });

      const appLink = `t3code://pair?pairingUrl=${encodeURIComponent(direct)}`;
      expect(extractPairingLinkFields(appLink)).toEqual({
        host: "https://desktop.tail.ts.net:8443",
        pairingCode: "Q8RZ-3NWD-5KTC",
      });
      expect(parsePairingFields({ host: appLink, pairingCode: "" })).toEqual({
        host: "https://desktop.tail.ts.net:8443",
        pairingCode: "Q8RZ-3NWD-5KTC",
      });

      expect(extractPairingLinkFields("t3code://pair?invalid=1")).toBeNull();
    });
  });

  it("clears field validation errors when a t3code://pair link is entered in the host field", () => {
    withWindowOrigin("https://app.example.test", () => {
      const appLink = `t3code://pair?pairingUrl=${encodeURIComponent("https://box.tail.ts.net/pair#token=ABCD-EFGH-JKLM")}`;
      expect(hasPairingCodeProblem({ host: appLink, pairingCode: "" })).toEqual({});
      expect(Object.keys(hasPairingCodeProblem({ host: "", pairingCode: "" }))).toEqual([
        "host",
        "pairingCode",
      ]);
    });
  });
});

describe("classifyPairingCredential", () => {
  it("uses PAIRING_CODE_LENGTH for code cells and masks long or non-code secrets", () => {
    const empty = classifyPairingCredential("");
    assert(empty.kind === "empty");
    expect(empty.groups.flat()).toHaveLength(PAIRING_CODE_LENGTH);

    const code = classifyPairingCredential("q8rz-3nwd-5ktc");
    expect(code).toEqual({
      kind: "code",
      length: PAIRING_CODE_LENGTH,
      complete: true,
      validAlphabet: true,
      groups: [
        ["Q", "8", "R", "Z"],
        ["3", "N", "W", "D"],
        ["5", "K", "T", "C"],
      ],
    });

    const partial = classifyPairingCredential("Q8RZ");
    expect(partial.kind).toBe("code");
    if (partial.kind === "code") {
      expect(partial.complete).toBe(false);
      expect(partial.length).toBe(4);
      expect(partial.groups.flat()).toHaveLength(PAIRING_CODE_LENGTH);
    }

    const longSecret = "s".repeat(PAIRING_CODE_LENGTH + 24);
    const classifiedLong = classifyPairingCredential(longSecret);
    expect(classifiedLong.kind).toBe("secret");
    if (classifiedLong.kind === "secret") {
      expect(classifiedLong.length).toBe(longSecret.length);
      expect(classifiedLong.masked).not.toContain("s");
    }

    const punctuated = classifyPairingCredential("tok_abc123");
    expect(punctuated.kind).toBe("secret");
  });
});

describe("extractSafeHostLabel", () => {
  it("drops credentials, query strings, paths, and fragments from host labels", () => {
    expect(
      extractSafeHostLabel("https://user:pass@desktop.tail.ts.net:443/pair#token=SECRET"),
    ).toBe("desktop.tail.ts.net");
    expect(
      extractSafeHostLabel(
        "https://app.t3.codes/pair?host=https%3A%2F%2Fbox.example.com#token=XYZ",
      ),
    ).toBe("box.example.com");
    expect(extractSafeHostLabel("t3code://pair?pairingUrl=not-a-valid-url")).toBeNull();
    expect(extractSafeHostLabel("box.local:3773/path?token=SECRET")).toBe("box.local:3773");
  });
});

describe("buildPairingPermissionRows", () => {
  it("reports pending before review, unknown for older hosts, and exact grants when reviewed", () => {
    expect(buildPairingPermissionRows("draft", null).map((row) => row.grant)).toEqual([
      "pending",
      "pending",
      "pending",
      "off",
    ]);
    expect(buildPairingPermissionRows("reviewed", null).map((row) => row.grant)).toEqual([
      "unknown",
      "unknown",
      "unknown",
      "off",
    ]);

    const rows = buildPairingPermissionRows("reviewed", {
      environmentId: EnvironmentId.make("env-1"),
      label: "Studio",
      expiresAt: "2026-12-19T00:00:00.000Z",
      admin: false,
      projects: true,
      commands: false,
      manageAccess: false,
    });
    expect(rows).toEqual([
      { id: "projects", grant: "allowed" },
      { id: "commands", grant: "off" },
      { id: "manageAccess", grant: "off" },
      { id: "otherMachines", grant: "off" },
    ]);
  });
});

describe("formatReviewExpiry and redactPairingSecret", () => {
  it("flags past timestamps relative to the provided clock and handles invalid dates", () => {
    const expired = formatReviewExpiry(
      "2026-01-01T00:00:00.000Z",
      "locale",
      Date.parse("2026-01-02T00:00:00Z"),
    );
    expect(expired?.expired).toBe(true);

    const future = formatReviewExpiry(
      "2026-01-03T00:00:00.000Z",
      "locale",
      Date.parse("2026-01-02T00:00:00Z"),
    );
    expect(future?.expired).toBe(false);

    expect(formatReviewExpiry("not-a-date", "locale", 0)).toEqual({
      label: "not-a-date",
      expired: false,
    });
  });

  it("redacts raw and hyphen-stripped secrets from error text", () => {
    expect(redactPairingSecret("Rejected Q8RZ-3NWD-5KTC by host", "Q8RZ-3NWD-5KTC")).toBe(
      "Rejected [redacted] by host",
    );
    expect(redactPairingSecret("Rejected Q8RZ3NWD5KTC by host", "Q8RZ-3NWD-5KTC")).toBe(
      "Rejected [redacted] by host",
    );
  });
});
