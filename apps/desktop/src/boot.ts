if (process.argv.includes("--first-light-setup") && process.env.CQ_SETUP_EXE) {
  require("./firstLightSetup.cjs");
} else {
  require("./compileCache.cjs");
  require("./main.cjs");
}
