import { assert, describe, it } from "@effect/vitest";

import {
  npmNetworkConfig,
  npmNetworkEnvironment,
  resolveDownloadProxy,
} from "./managedInstallationNetwork.ts";
import { countLockedDownloads } from "./managedInstallationNpm.ts";

describe("isolated npm settings", () => {
  it("keeps only the proxy and certificate settings of an .npmrc", () => {
    assert.strictEqual(
      npmNetworkConfig(
        [
          "registry=https://mirror.example/",
          "//mirror.example/:_authToken=secret",
          "ignore-scripts=false",
          "; proxy=http://commented",
          "https-proxy = http://${PROXY_USER}@proxy.example:8080",
          "cafile=~/corp.pem",
          'ca[]="-----BEGIN CERTIFICATE-----\\nAA"',
          "noproxy=.example",
        ].join("\r\n"),
        { PROXY_USER: "me" },
        "/home/me",
      ),
      [
        "https-proxy=http://me@proxy.example:8080",
        "cafile=/home/me/corp.pem",
        'ca[]="-----BEGIN CERTIFICATE-----\\nAA"',
        "noproxy=.example",
        "",
      ].join("\n"),
    );
  });

  it("passes on proxy and certificate variables, but no keys, tokens or Node options", () => {
    assert.deepEqual(
      npmNetworkEnvironment({
        HTTPS_PROXY: "http://proxy",
        no_proxy: "localhost",
        npm_config_https_proxy: "http://proxy",
        NPM_CONFIG_CAFILE: "/corp.pem",
        NODE_EXTRA_CA_CERTS: "/corp.pem",
        npm_config_registry: "https://mirror.example",
        npm_config_ignore_scripts: "false",
        NPM_TOKEN: "secret",
        NODE_OPTIONS: "--require x",
        DEEPSEEK_API_KEY: "secret",
      }),
      {
        HTTPS_PROXY: "http://proxy",
        no_proxy: "localhost",
        npm_config_https_proxy: "http://proxy",
        NPM_CONFIG_CAFILE: "/corp.pem",
        NODE_EXTRA_CA_CERTS: "/corp.pem",
      },
    );
  });

  it.each([
    { env: {}, npm: "", expected: null },
    {
      // Lower case wins, as in curl, and a bare address means http.
      env: { HTTPS_PROXY: "http://upper", https_proxy: "lower.example:8080", no_proxy: ".corp" },
      npm: "https-proxy=http://npm\nnoproxy=.lab\n",
      expected: {
        source: "environment",
        addresses: { http: "", https: "http://lower.example:8080/" },
        noProxy: ".corp,.lab",
      },
    },
    {
      env: { ALL_PROXY: "socks5://proxy:1080" },
      npm: "",
      expected: {
        source: "environment",
        addresses: { http: "socks5://proxy:1080", https: "socks5://proxy:1080" },
        noProxy: "",
      },
    },
    {
      // npm sends secure requests through `proxy` too.
      env: { npm_config_https_proxy: "null" },
      npm: "proxy=http://npm:1\nhttps-proxy=http://old\n",
      expected: {
        source: "npm",
        addresses: { http: "http://npm:1/", https: "http://npm:1/" },
        noProxy: "",
      },
    },
    {
      env: { HTTPS_PROXY: "http://me:100%@proxy" },
      npm: "",
      expected: { source: "environment", addresses: null, noProxy: "" },
    },
  ])("finds the download proxy in $env and $npm", ({ env, npm, expected }) => {
    assert.deepEqual(resolveDownloadProxy(env, { global: "", user: npm }), expected);
  });

  it("counts the packages a machine downloads", () => {
    const resolved = (name: string) => `https://registry.npmjs.org/${name}.tgz`;
    const lock = JSON.stringify({
      packages: {
        "": { name: "root" },
        "node_modules/a": { resolved: resolved("a") },
        "node_modules/b/node_modules/a": { resolved: resolved("a") },
        "node_modules/local": { resolved: "file:local.tgz" },
        "node_modules/mac": { resolved: resolved("mac"), os: ["darwin"] },
        "node_modules/not-windows": { resolved: resolved("nw"), os: ["!win32"] },
        "node_modules/x64": { resolved: resolved("x64"), os: "win32", cpu: ["x64"] },
      },
    });
    const host = { platform: "win32", architecture: "x64", libc: "glibc" };
    assert.strictEqual(countLockedDownloads(lock, host), 2);
    assert.strictEqual(countLockedDownloads("{", host), null);
  });
});
