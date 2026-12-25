/**
 * What codeQomposer downloads for ZCode. Every file must match its SHA-256, and Z.ai's installer
 * must also carry Z.ai's signature, before anything runs.
 */
export const ZCODE_ADAPTER_REPOSITORY = "ExtraHighEffort-Labs/zcode-acp";
/** Adapter versions this driver was written for, both downloaded and already on the computer. */
export const ZCODE_ADAPTER_RANGE = ">=0.1.4 <0.2.0";
export const ZCODE_ADAPTER_TAG = /^v(0\.1\.\d+)$/u;
export const zcodeAdapterAsset = (version: string) => `zcode-acp-${version}-win32-x64.zip`;

export interface ZCodeAdapterRelease {
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
  readonly bytes: number;
}

export const ZCODE_ADAPTER_RELEASE: ZCodeAdapterRelease = {
  version: "0.1.4",
  url: "https://github.com/ExtraHighEffort-Labs/zcode-acp/releases/download/v0.1.4/zcode-acp-0.1.4-win32-x64.zip",
  sha256: "8f450545754bd4ca9a96f6ce47652453a649263bb152db2a72f836a3f4c3ec4a",
  bytes: 2_611_540,
};

export interface ZCodeDesktopRelease {
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
  readonly bytes: number;
  /** The organization (O=) in the certificate that signed the installer. */
  readonly publisher: string;
}

/** 4.2.0 is the only build whose worker controls the adapter has checked. */
export const ZCODE_DESKTOP_RELEASE: ZCodeDesktopRelease = {
  version: "4.2.0",
  url: "https://cdn-zcode.z.ai/zcode/electron/releases/4.2.0/windows-x64/ZCode-4.2.0-win-x64.exe",
  sha256: "5575bcdd5552ac762ea8eae0bccc8806eb5178bc698712d63a14fb583066cb74",
  bytes: 238_744_192,
  publisher: "北京智谱华章科技股份有限公司",
};
