import { assert, describe, it } from "@effect/vitest";

import {
  buildFatalCrashDialogSpec,
  buildMainWindowRecoveryDiagnostics,
  buildMainWindowRecoveryHtml,
  buildUnresponsiveDialogSpec,
  hasDistinctPreservedRoute,
  isMainWindowRecoveryActionUrl,
  parseMainWindowRecoveryAction,
  planRendererCrashRecovery,
  RENDERER_RECOVERY_DELAYS_MS,
  RENDERER_RECOVERY_WINDOW_MS,
  resolveSafeRecoveryUrl,
  sanitizeUrlForLog,
  selectRecoveryTargetUrl,
} from "./MainWindowRecovery.ts";

describe("MainWindowRecovery", () => {
  const baseUrl = "t3code://app/";

  it("preserves exact safe same-origin hash routes and rejects unsafe or sensitive targets", () => {
    for (const [candidate, expected] of [
      ["t3code://app/", "t3code://app/"],
      ["t3code://app/#", "t3code://app/"],
      ["t3code://app/#/", "t3code://app/"],
      ["t3code://app/#/local/thread-42", "t3code://app/#/local/thread-42"],
      ["t3code://app/#/draft/draft-abc", "t3code://app/#/draft/draft-abc"],
      ["t3code://app/#/settings/connections", "t3code://app/#/settings/connections"],
      [
        "t3code://app/#/automations?machine=m1&task=t1&view=runs&run=r1",
        "t3code://app/#/automations?machine=m1&task=t1&view=runs&run=r1",
      ],
      [
        "t3code://app/#/machines?machine=local&view=workspace&thread=t1",
        "t3code://app/#/machines?machine=local&view=workspace&thread=t1",
      ],
      ["t3code://app/#/settings/access#network", "t3code://app/#/settings/access#network"],
    ] as const) {
      assert.equal(resolveSafeRecoveryUrl(baseUrl, candidate), expected, candidate);
    }

    for (const unsafe of [
      "",
      "about:blank",
      "data:text/html,<p>recovery</p>",
      "https://example.com/#/local/thread-42",
      "t3code-dev://app/#/local/thread-42",
      "t3code://other/#/local/thread-42",
      "t3code://user:pass@app/#/local/thread-42",
      "t3code://app/?token=secret#/local/thread-42",
      "t3code://app/#codex-auth=one-time-code",
      "t3code://app/#//evil.example/path",
      "t3code://app/#/pair",
      "t3code://app/#/pair?token=secret",
      "t3code://app/#/connect?code=abc",
      "t3code://app/#/connect-agent",
      "t3code://app/#/approve-agent",
      "t3code://app/#/guest?share=1",
      "t3code://app/#/new?prompt=run+command",
      "t3code://app/#/link/thread-1?prompt=secret",
      "t3code://app/#/local/thread-1?token=abc",
      "t3code://app/#/local/thread-1?code=oauth",
      "t3code://app/#/local/thread-1?prompt=do+something",
      "t3code://app/#/settings/connections#codex-auth=abc",
      `t3code://app/#/local/thread-1\nheader`,
    ]) {
      assert.isNull(resolveSafeRecoveryUrl(baseUrl, unsafe), unsafe);
    }
  });

  it("falls back to remembered safe route on recovery/blank pages and to home on unsafe active routes", () => {
    const threadUrl = "t3code://app/#/local/thread-42";
    assert.equal(
      selectRecoveryTargetUrl({
        baseApplicationUrl: baseUrl,
        lastSafeUrl: threadUrl,
        currentUrl: "data:text/html;charset=utf-8,recovery",
        inRecoveryPage: true,
      }),
      threadUrl,
    );
    assert.equal(
      selectRecoveryTargetUrl({
        baseApplicationUrl: baseUrl,
        lastSafeUrl: threadUrl,
        currentUrl: "about:blank",
        inRecoveryPage: false,
      }),
      threadUrl,
    );
    assert.equal(
      selectRecoveryTargetUrl({
        baseApplicationUrl: baseUrl,
        lastSafeUrl: threadUrl,
        currentUrl: "chrome-error://chromewebdata/",
        inRecoveryPage: false,
      }),
      threadUrl,
    );
    assert.equal(
      selectRecoveryTargetUrl({
        baseApplicationUrl: baseUrl,
        lastSafeUrl: threadUrl,
        currentUrl: "t3code://app/#/pair?token=spent",
        inRecoveryPage: false,
      }),
      baseUrl,
    );
    assert.isTrue(hasDistinctPreservedRoute(baseUrl, threadUrl));
    assert.isFalse(hasDistinctPreservedRoute(baseUrl, baseUrl));
  });

  it("distinguishes normal exit, bounded auto-recovery, crash-loop pause, and native dialog escalation", () => {
    assert.deepEqual(
      planRendererCrashRecovery({
        reason: "clean-exit",
        recentRecoveryTimestamps: [],
        nowMs: 1_000,
        inRecoveryPage: false,
      }),
      { kind: "ignore", nextTimestamps: [] },
    );

    let timestamps: readonly number[] = [];
    for (let index = 0; index < RENDERER_RECOVERY_DELAYS_MS.length; index++) {
      const plan = planRendererCrashRecovery({
        reason: "oom",
        recentRecoveryTimestamps: timestamps,
        nowMs: 10_000 + index * 2_000,
        inRecoveryPage: false,
      });
      assert.equal(plan.kind, "auto-reload");
      if (plan.kind === "auto-reload") {
        assert.equal(plan.attempt, index + 1);
        assert.equal(plan.delayMs, RENDERER_RECOVERY_DELAYS_MS[index]);
      }
      timestamps = plan.nextTimestamps;
    }

    const crashLoop = planRendererCrashRecovery({
      reason: "oom",
      recentRecoveryTimestamps: timestamps,
      nowMs: 20_000,
      inRecoveryPage: false,
    });
    assert.equal(crashLoop.kind, "recovery-page");

    // Once the previous window expires, isolated crashes recover automatically again.
    const afterWindow = planRendererCrashRecovery({
      reason: "crashed",
      recentRecoveryTimestamps: timestamps,
      nowMs: 20_000 + RENDERER_RECOVERY_WINDOW_MS,
      inRecoveryPage: false,
    });
    assert.equal(afterWindow.kind, "auto-reload");

    // Launch failures and crashes while already showing the recovery page escalate to a native dialog.
    assert.equal(
      planRendererCrashRecovery({
        reason: "launch-failed",
        recentRecoveryTimestamps: [],
        nowMs: 1_000,
        inRecoveryPage: false,
      }).kind,
      "native-dialog",
    );
    assert.equal(
      planRendererCrashRecovery({
        reason: "crashed",
        recentRecoveryTimestamps: [],
        nowMs: 1_000,
        inRecoveryPage: true,
      }).kind,
      "native-dialog",
    );
  });

  it("renders accessible, scriptless, content-free recovery HTML and action URLs", () => {
    const html = buildMainWindowRecoveryHtml({
      appVersion: "0.0.31",
      platform: "win32",
      processArch: "x64",
      incident: { kind: "crash-loop", reason: "oom", exitCode: -536870904, attempts: 4 },
      hasPreservedRoute: true,
      copied: true,
      logDir: "C:/isolated/logs",
    });

    assert.include(html, '<html lang="en">');
    assert.include(html, "default-src 'none'; style-src 'unsafe-inline'");
    assert.include(html, "<main>");
    assert.include(html, "<h1>Window stopped unexpectedly</h1>");
    assert.include(html, "https://renderer-recovery.invalid/reload");
    assert.include(html, "https://renderer-recovery.invalid/home");
    assert.include(html, "https://renderer-recovery.invalid/copy");
    assert.include(html, "https://renderer-recovery.invalid/quit");
    assert.include(html, '<p class="status" role="status">Details copied.</p>');
    assert.include(html, "Preserved safe route: yes");

    assert.isTrue(isMainWindowRecoveryActionUrl("https://renderer-recovery.invalid/reload"));
    assert.isFalse(isMainWindowRecoveryActionUrl("https://example.com/reload"));
    assert.equal(parseMainWindowRecoveryAction("https://renderer-recovery.invalid/home"), "home");
    assert.isNull(parseMainWindowRecoveryAction("https://renderer-recovery.invalid/unknown"));

    const diagnostics = buildMainWindowRecoveryDiagnostics({
      appVersion: "0.0.31",
      platform: "win32",
      processArch: "x64",
      incident: { kind: "load-failed", errorCode: -2, errorDescription: "ERR_FAILED" },
      preservedRoute: false,
      logDir: "C:/isolated/logs",
    });
    assert.include(diagnostics, "Error code: -2");
    assert.include(diagnostics, "Preserved safe route: no");

    assert.deepEqual(
      sanitizeUrlForLog(baseUrl, "t3code://app/#/local/secret-thread?prompt=private"),
      { sameOrigin: true, protocol: "t3code:" },
    );
    assert.deepEqual(sanitizeUrlForLog(baseUrl, "https://external.example/secret?token=1"), {
      sameOrigin: false,
      protocol: "https:",
    });
  });

  it("defaults unresponsive prompts to non-destructive waiting and maps dialog choices safely", () => {
    const withRoute = buildUnresponsiveDialogSpec(true);
    assert.equal(withRoute.options.defaultId, 0);
    assert.equal(withRoute.options.cancelId, 0);
    assert.equal(withRoute.actionForResponse(0), "wait");
    assert.equal(withRoute.actionForResponse(1), "reload");
    assert.equal(withRoute.actionForResponse(2), "home");
    assert.equal(withRoute.actionForResponse(3), "quit");
    assert.equal(withRoute.actionForResponse(99), "wait");

    const fatalHome = buildFatalCrashDialogSpec({
      reason: "launch-failed",
      exitCode: -1,
      hasPreservedRoute: false,
      inRecoveryPage: false,
    });
    assert.equal(fatalHome.actionForResponse(0), "reload");
    assert.equal(fatalHome.actionForResponse(1), "quit");
    assert.equal(fatalHome.actionForResponse(2), "dismiss");
  });
});
