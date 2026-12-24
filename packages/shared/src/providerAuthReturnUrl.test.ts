import { describe, expect, it } from "vite-plus/test";
import { desktopProviderAuthReturnUrl, providerAuthReturnUrl } from "./providerAuthReturnUrl.ts";

describe("provider auth return destinations", () => {
  it.each(["t3code", "myharness-preview"])(
    "returns to %s Welcome and the selected settings instance",
    (scheme) => {
      expect(providerAuthReturnUrl(`${scheme}://app/welcome?code=secret#agents:machine-id`)).toBe(
        `${scheme}://app/welcome#agents:machine-id`,
      );
      const welcome = `${scheme}://app/welcome`;
      expect(
        providerAuthReturnUrl(`${welcome}?code=secret&instanceId=codex_work#agents:machine-id`),
      ).toBe(`${welcome}?instanceId=codex_work#agents:machine-id`);
      for (const invalid of ["instanceId=work&instanceId=home", "instanceId=invalid%20slug"]) {
        expect(providerAuthReturnUrl(`${welcome}?${invalid}#agents:machine-id`)).toBe(
          `${welcome}#agents:machine-id`,
        );
      }
      expect(
        providerAuthReturnUrl(
          `${scheme}://app/settings?machine=work&project=p&checkout=c&environmentId=e&instanceId=i&state=private#fragment`,
        ),
      ).toBe(
        `${scheme}://app/settings?machine=work&project=p&checkout=c&environmentId=e&instanceId=i`,
      );
      expect(providerAuthReturnUrl(`${scheme}://app/welcome?instanceId=work#unexpected`)).toBe(
        `${scheme}://app/welcome`,
      );
      expect(
        providerAuthReturnUrl(`${scheme}://app/settings/providers?instanceId=work&code=secret`),
      ).toBe(`${scheme}://app/settings/providers?instanceId=work`);
    },
  );
  it("keeps hosted Welcome returns free of account parameters and out of desktop navigation", () => {
    const href = "https://app.t3.codes/welcome?instanceId=work#agents:laptop";
    expect(providerAuthReturnUrl(href)).toBe("https://app.t3.codes/welcome#agents:laptop");
    expect(desktopProviderAuthReturnUrl(href, "t3code:")).toBeUndefined();
  });
  it.each([
    "myharness-preview://app.example/welcome",
    "myharness-preview://app:1234/settings",
    "myharness-preview://user:pass@app/welcome",
    "myharness-preview://app/settings/../elsewhere",
    "myharness-preview://app/settings-other",
    "myharness-preview://app/#/welcome",
    "another-preview://app/settings",
    "t3code://attacker/welcome",
    "t3code://app/welcome/../evil",
    "https://attacker.example/welcome",
  ])("rejects %s", (url) => expect(providerAuthReturnUrl(url)).toBeUndefined());
});
