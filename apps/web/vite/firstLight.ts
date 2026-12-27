import * as NodeURL from "node:url";
import { defineConfig } from "vite-plus";
import { distributionDefine } from "../../../scripts/lib/public-config.ts";

// The extracted installer runs before the backend, router or application profile exists.
const root = NodeURL.fileURLToPath(new URL("../", import.meta.url));
export default defineConfig({
  root,
  define: distributionDefine,
  base: "./",
  publicDir: false,
  build: {
    outDir: NodeURL.fileURLToPath(
      new URL("../../desktop/dist-electron/first-light", import.meta.url),
    ),
    emptyOutDir: true,
    rolldownOptions: { input: root + "first-light.html" },
  },
});
