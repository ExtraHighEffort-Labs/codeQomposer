/** The builds a new installation gets. Every hash comes from the vendor's own release page. */

export const NODE_VERSION = "24.24.0";

interface NodeAsset {
  readonly fileName: string;
  readonly sha256: string;
  readonly bytes: number;
}

const NODE_ASSETS: Readonly<Record<string, NodeAsset>> = {
  "win32-x64": {
    fileName: `node-v${NODE_VERSION}-win-x64.zip`,
    sha256: "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc",
    bytes: 37_858_374,
  },
  "win32-arm64": {
    fileName: `node-v${NODE_VERSION}-win-arm64.zip`,
    sha256: "e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f",
    bytes: 33_985_219,
  },
  "darwin-arm64": {
    fileName: `node-v${NODE_VERSION}-darwin-arm64.tar.gz`,
    sha256: "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
    bytes: 53_188_409,
  },
  "darwin-x64": {
    fileName: `node-v${NODE_VERSION}-darwin-x64.tar.gz`,
    sha256: "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272",
    bytes: 54_598_457,
  },
  "linux-arm64": {
    fileName: `node-v${NODE_VERSION}-linux-arm64.tar.gz`,
    sha256: "b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8",
    bytes: 58_151_492,
  },
  "linux-x64": {
    fileName: `node-v${NODE_VERSION}-linux-x64.tar.gz`,
    sha256: "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937",
    bytes: 58_536_341,
  },
};

export const nodeAssetFor = (platform: string, architecture: string): NodeAsset | undefined =>
  NODE_ASSETS[`${platform}-${architecture}`];

export const nodeAssetUrl = (asset: NodeAsset) =>
  `https://nodejs.org/dist/v${NODE_VERSION}/${asset.fileName}`;

export const HARNESS_PACKAGE = "@deepseek-ai/dsh";
export const HARNESS_VERSION = "0.3.0-rc.4";
/** What the adapter supports: this version and later, below the first build of the next minor. */
export const HARNESS_MINIMUM_VERSION = "0.3.0-rc.2";
export const HARNESS_VERSION_CEILING = "0.4.0-0";

/** npm also has a package of this name from another author, so it is never installed by name. */
export const ADAPTER_PACKAGE = "deepseek-harness-acp";
export const ADAPTER_REPOSITORY = "ExtraHighEffort-Labs/deepseek-harness-acp";
export const ADAPTER_VERSION_PATTERN = /^0\.0\.\d+$/u;
/** The first release with steering, forks from a message and token counts per turn. */
export const ADAPTER_MINIMUM_VERSION = "0.0.104";

export const adapterTarballName = (version: string) => `${ADAPTER_PACKAGE}-${version}.tgz`;
const adapterTarballUrl = (version: string) =>
  `https://github.com/${ADAPTER_REPOSITORY}/releases/download/v${version}/${adapterTarballName(version)}`;

export interface AdapterRelease {
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
  readonly bytes: number;
}

export const PINNED_ADAPTER: AdapterRelease = {
  version: "0.0.104",
  url: adapterTarballUrl("0.0.104"),
  sha256: "5e1eb30c76f520beba411547e15dbe6de4ee132b191389954bde7af52abf04be",
  bytes: 139_657,
};
