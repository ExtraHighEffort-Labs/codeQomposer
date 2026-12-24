// oxlint-disable effecttsgo/node-builtin-import -- shared with the standalone setup process before the Effect runtime exists.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { FirstLightPackage } from "./firstLightPackages.ts";

declare const __FIRST_LIGHT_PROFILE__: string;

export function packageCache() {
  const base = process.env.LOCALAPPDATA;
  if (!base || !NodePath.isAbsolute(base)) throw new Error("Windows app storage is unavailable.");
  return NodePath.join(base, "codeQomposer", "Installers");
}

// An old installer alone says nothing about the migrations the running app understands.
// Record the installed package's digest and build-time migration manifest together.
function receipt(pkg: FirstLightPackage) {
  return NodePath.join(packageCache(), pkg.sha256 + ".profile");
}

export async function rememberProfile(pkg: FirstLightPackage) {
  await NodeFSP.writeFile(receipt(pkg), __FIRST_LIGHT_PROFILE__, {
    encoding: "utf8",
    flag: "wx",
  }).catch(async (cause: unknown) => {
    if (!(await sameProfile(pkg))) throw cause;
  });
}

export async function sameProfile(pkg: FirstLightPackage) {
  return (
    (await NodeFSP.readFile(receipt(pkg), "utf8").catch(() => null)) === __FIRST_LIGHT_PROFILE__
  );
}
