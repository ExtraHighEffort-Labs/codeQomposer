// Every release channel ships the codeQomposer icons.
export const BRAND_ASSET_PATHS = {
  productionMacIconPng: "assets/myharness/myharness-universal-1024.png",
  productionLinuxIconPng: "assets/myharness/myharness-universal-1024.png",
  productionWindowsIconIco: "assets/myharness/myharness-windows.ico",
  productionWebFaviconIco: "assets/myharness/myharness-web-favicon.ico",
  productionWebFavicon16Png: "assets/myharness/myharness-web-favicon-16x16.png",
  productionWebFavicon32Png: "assets/myharness/myharness-web-favicon-32x32.png",
  productionWebAppleTouchIconPng: "assets/myharness/myharness-web-apple-touch-180.png",
  productionWebIcon192Png: "assets/myharness/myharness-web-icon-192x192.png",
  productionWebIcon512Png: "assets/myharness/myharness-web-icon-512x512.png",

  nightlyMacIconPng: "assets/myharness/myharness-universal-1024.png",
  nightlyLinuxIconPng: "assets/myharness/myharness-universal-1024.png",
  nightlyWindowsIconIco: "assets/myharness/myharness-windows.ico",
  nightlyWebFaviconIco: "assets/myharness/myharness-web-favicon.ico",
  nightlyWebFavicon16Png: "assets/myharness/myharness-web-favicon-16x16.png",
  nightlyWebFavicon32Png: "assets/myharness/myharness-web-favicon-32x32.png",
  nightlyWebAppleTouchIconPng: "assets/myharness/myharness-web-apple-touch-180.png",
  nightlyWebIcon192Png: "assets/myharness/myharness-web-icon-192x192.png",
  nightlyWebIcon512Png: "assets/myharness/myharness-web-icon-512x512.png",

  myHarnessDesktopIconPng: "assets/myharness/myharness-universal-1024.png",
  myHarnessWindowsIconIco: "assets/myharness/myharness-windows.ico",
  myHarnessWebFaviconIco: "assets/myharness/myharness-web-favicon.ico",
  myHarnessWebFavicon16Png: "assets/myharness/myharness-web-favicon-16x16.png",
  myHarnessWebFavicon32Png: "assets/myharness/myharness-web-favicon-32x32.png",
  myHarnessWebAppleTouchIconPng: "assets/myharness/myharness-web-apple-touch-180.png",
  myHarnessWebIcon192Png: "assets/myharness/myharness-web-icon-192x192.png",
  myHarnessWebIcon512Png: "assets/myharness/myharness-web-icon-512x512.png",

  developmentWebFaviconIco: "assets/myharness/myharness-web-favicon.ico",
  developmentWebFavicon16Png: "assets/myharness/myharness-web-favicon-16x16.png",
  developmentWebFavicon32Png: "assets/myharness/myharness-web-favicon-32x32.png",
  developmentWebAppleTouchIconPng: "assets/myharness/myharness-web-apple-touch-180.png",
  developmentWebIcon192Png: "assets/myharness/myharness-web-icon-192x192.png",
  developmentWebIcon512Png: "assets/myharness/myharness-web-icon-512x512.png",
} as const;

export type WebAssetBrand = "development" | "nightly" | "production" | "myharness";

export const WEB_ASSET_CHANNELS = ["latest", "nightly"] as const;

export type WebAssetChannel = (typeof WEB_ASSET_CHANNELS)[number];

export function resolveWebAssetBrandForChannel(channel: WebAssetChannel): WebAssetBrand {
  return channel === "nightly" ? "nightly" : "production";
}

export interface IconOverride {
  readonly sourceRelativePath: string;
  readonly targetRelativePath: string;
}

const WEB_ICON_TARGET_FILENAMES = {
  faviconIco: "favicon.ico",
  favicon16Png: "favicon-16x16.png",
  favicon32Png: "favicon-32x32.png",
  appleTouchIconPng: "apple-touch-icon.png",
  icon192Png: "icon-192x192.png",
  icon512Png: "icon-512x512.png",
} as const;

const WEB_ICON_SOURCE_PATHS_BY_BRAND = {
  development: {
    faviconIco: BRAND_ASSET_PATHS.developmentWebFaviconIco,
    favicon16Png: BRAND_ASSET_PATHS.developmentWebFavicon16Png,
    favicon32Png: BRAND_ASSET_PATHS.developmentWebFavicon32Png,
    appleTouchIconPng: BRAND_ASSET_PATHS.developmentWebAppleTouchIconPng,
    icon192Png: BRAND_ASSET_PATHS.developmentWebIcon192Png,
    icon512Png: BRAND_ASSET_PATHS.developmentWebIcon512Png,
  },
  nightly: {
    faviconIco: BRAND_ASSET_PATHS.nightlyWebFaviconIco,
    favicon16Png: BRAND_ASSET_PATHS.nightlyWebFavicon16Png,
    favicon32Png: BRAND_ASSET_PATHS.nightlyWebFavicon32Png,
    appleTouchIconPng: BRAND_ASSET_PATHS.nightlyWebAppleTouchIconPng,
    icon192Png: BRAND_ASSET_PATHS.nightlyWebIcon192Png,
    icon512Png: BRAND_ASSET_PATHS.nightlyWebIcon512Png,
  },
  production: {
    faviconIco: BRAND_ASSET_PATHS.productionWebFaviconIco,
    favicon16Png: BRAND_ASSET_PATHS.productionWebFavicon16Png,
    favicon32Png: BRAND_ASSET_PATHS.productionWebFavicon32Png,
    appleTouchIconPng: BRAND_ASSET_PATHS.productionWebAppleTouchIconPng,
    icon192Png: BRAND_ASSET_PATHS.productionWebIcon192Png,
    icon512Png: BRAND_ASSET_PATHS.productionWebIcon512Png,
  },
  myharness: {
    faviconIco: BRAND_ASSET_PATHS.myHarnessWebFaviconIco,
    favicon16Png: BRAND_ASSET_PATHS.myHarnessWebFavicon16Png,
    favicon32Png: BRAND_ASSET_PATHS.myHarnessWebFavicon32Png,
    appleTouchIconPng: BRAND_ASSET_PATHS.myHarnessWebAppleTouchIconPng,
    icon192Png: BRAND_ASSET_PATHS.myHarnessWebIcon192Png,
    icon512Png: BRAND_ASSET_PATHS.myHarnessWebIcon512Png,
  },
} as const satisfies Record<WebAssetBrand, Record<keyof typeof WEB_ICON_TARGET_FILENAMES, string>>;

export function resolveWebIconOverrides(
  brand: WebAssetBrand,
  targetDirectory: string,
): ReadonlyArray<IconOverride> {
  const sourcePaths = WEB_ICON_SOURCE_PATHS_BY_BRAND[brand];
  return [
    {
      sourceRelativePath: sourcePaths.faviconIco,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.faviconIco}`,
    },
    {
      sourceRelativePath: sourcePaths.favicon16Png,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.favicon16Png}`,
    },
    {
      sourceRelativePath: sourcePaths.favicon32Png,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.favicon32Png}`,
    },
    {
      sourceRelativePath: sourcePaths.appleTouchIconPng,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.appleTouchIconPng}`,
    },
    {
      sourceRelativePath: sourcePaths.icon192Png,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.icon192Png}`,
    },
    {
      sourceRelativePath: sourcePaths.icon512Png,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.icon512Png}`,
    },
  ];
}

export const DEVELOPMENT_ICON_OVERRIDES = resolveWebIconOverrides("development", "dist/client");
