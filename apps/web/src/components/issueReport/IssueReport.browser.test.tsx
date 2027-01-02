import "~/index.css";

import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import {
  AuthOrchestrationReadScope,
  IssueReportError,
  type IssueReportInput,
  WS_METHODS,
} from "@t3tools/contracts";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import {
  answerRpc,
  disconnect,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { IssueReportDialogHost } from "../LazyRootDialogs";
import { AboutHelp } from "../settings/AboutReleases";
import { SidebarProvider } from "../ui/sidebar";
import { ToastProvider } from "../ui/toast";
import { closeIssueReport, openIssueReport, writeIssueReportDraft } from "./issueReportState";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the socket is the only fake layer, as in every fakeEnvironment test
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const ISSUE = "https://github.com/ExtraHighEffort-Labs/codeQomposer/issues/7";

type ReportFailure = IssueReportError | ConnectionTransientError;

/** Both ways in and the dialog's host, which the app keeps at its root. */
const openApp = () =>
  render(
    <AppAtomRegistryProvider>
      <ToastProvider>
        <SidebarProvider>
          {/* As the command palette opens it. */}
          <button type="button" onClick={openIssueReport}>
            Report from palette
          </button>
          <AboutHelp />
        </SidebarProvider>
        <IssueReportDialogHost />
      </ToastProvider>
    </AppAtomRegistryProvider>,
  );

/** The app with no project and a server that posts reports, which `submit` answers. */
function setup(options: {
  readonly account: string | null;
  readonly supported?: boolean;
  readonly readOnly?: boolean;
  readonly submit?: (
    input: IssueReportInput,
  ) => Effect.Effect<{ readonly url: string }, ReportFailure>;
}) {
  const stack = new DisposableStack();
  // Each case connects with its own scopes and report capability, including when shuffled.
  stack.defer(() => appAtomRegistry.reset());
  writeIssueReportDraft(null);
  closeIssueReport();
  stack.defer(() => {
    closeIssueReport();
    writeIssueReportDraft(null);
  });
  stack.use(
    installFakeEnvironment([], {
      noProjects: true,
      capabilities: { issueReports: options.supported ?? true },
      ...(options.readOnly ? { scopes: [AuthOrchestrationReadScope] } : {}),
    }),
  );
  if (options.readOnly) {
    // The app reads its scopes once per connection.
    disconnect()[Symbol.dispose]();
    stack.defer(() => disconnect()[Symbol.dispose]());
  }
  const accountReads = vi.fn(() => Effect.succeed({ account: options.account }));
  stack.use(answerRpc(WS_METHODS.sourceControlReportAccount, accountReads));
  const sent: Array<IssueReportInput> = [];
  stack.use(
    answerRpc(WS_METHODS.sourceControlReportIssue, (input: IssueReportInput) => {
      sent.push(input);
      return options.submit?.(input) ?? Effect.succeed({ url: ISSUE });
    }),
  );
  return Object.assign(stack, { sent, accountReads });
}

const dialog = page.getByRole("dialog");
const button = (name: string) => dialog.getByRole("button", { name, exact: true });
const openFromPalette = () => page.getByRole("button", { name: "Report from palette" }).click();
const previewText = () => dialog.element().querySelector("pre")?.textContent ?? "";

it("sends exactly the previewed text once and shows the issue", async () => {
  await page.viewport(1280, 800);
  const release = Deferred.makeUnsafe<void>();
  using fake = setup({
    account: "kai",
    submit: () => Deferred.await(release).pipe(Effect.as({ url: ISSUE })),
  });
  await using _app = await openApp();
  await openFromPalette();
  await button("Preview report").click();
  await expect.element(dialog.getByText("Add a title.")).toBeVisible();

  await dialog.getByLabelText("Title").fill("Draft title");
  await dialog.getByLabelText("What happened?").fill('It `stopped` & @someone saw\n"nothing"');
  await button("Preview report").click();
  await expect.element(dialog.getByText("Posting to GitHub as kai")).toBeVisible();
  await expect.element(dialog.getByText(/may notify @someone/)).toBeVisible();
  expect(previewText()).toContain("## Diagnostics");
  await dialog.getByRole("switch", { name: "Include app and system details" }).click();
  await vi.waitFor(() => expect(previewText()).not.toContain("## Diagnostics"));

  await button("Back").click();
  await dialog.getByLabelText("Title").fill("Final title");
  await button("Preview report").click();
  await expect.element(button("Submit report")).toBeEnabled();
  const shown = previewText();
  expect(shown).toBe('## What happened\n\nIt `stopped` & @someone saw\n"nothing"');
  expect(fake.sent).toEqual([]);

  await button("Submit report").dblClick();
  await expect.element(button("Submitting…")).toBeDisabled();
  Deferred.doneUnsafe(release, Effect.void);
  await expect.element(dialog.getByRole("link", { name: ISSUE })).toHaveAttribute("href", ISSUE);
  expect(fake.sent).toEqual([
    { reportId: expect.any(String), account: "kai", title: "Final title", body: shown },
  ]);

  await button("Done").click();
  await openFromPalette();
  await expect.element(dialog.getByLabelText("Title")).toHaveValue("");
});

it("keeps the draft through Cancel and a refused post, and brings a discarded one back", async () => {
  await page.viewport(1280, 800);
  using fake = setup({
    account: "kai",
    submit: () => Effect.fail(new IssueReportError({ reason: "failed", detail: "Try later." })),
  });
  await using _app = await openApp();
  await openFromPalette();
  await dialog.getByLabelText("Title").fill("Kept");
  await dialog.getByLabelText("What happened?").fill("Details");
  await button("Cancel").click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(fake.sent).toEqual([]);

  await openFromPalette();
  await expect.element(dialog.getByLabelText("What happened?")).toHaveValue("Details");
  await button("Preview report").click();
  await button("Submit report").click();
  await expect.element(dialog.getByText(/could not post the report this time/)).toBeVisible();
  // Nothing was posted, so the text is free to change again.
  await button("Back").click();
  await button("Discard draft").click();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.element(dialog.getByLabelText("Title")).toHaveValue("Kept");
  expect(fake.sent).toHaveLength(1);
});

it("holds a report cut off mid-post to the server that sent it, through a reload", async () => {
  await page.viewport(1280, 800);
  const cut = Deferred.makeUnsafe<never, ConnectionTransientError>();
  let answer: Effect.Effect<{ readonly url: string }, ReportFailure> = Deferred.await(cut);
  using fake = setup({ account: "kai", submit: () => answer });
  const toGitHub = dialog.getByRole("link", { name: "Continue on GitHub" });
  {
    await using _app = await openApp();
    await openFromPalette();
    await dialog.getByLabelText("Title").fill("Lost answer");
    await dialog.getByLabelText("What happened?").fill("Details");
    await button("Preview report").click();
    await button("Submit report").click();
    await expect.element(button("Submitting…")).toBeDisabled();
    {
      using _offline = disconnect();
      await expect.element(toGitHub).not.toBeInTheDocument();
      Deferred.doneUnsafe(
        cut,
        Effect.fail(new ConnectionTransientError({ reason: "transport", detail: "Socket closed" })),
      );
      await expect.element(dialog.getByText(/server that sent it is not available/)).toBeVisible();
      await expect.element(button("Submit report")).toBeDisabled();
      await expect.element(button("Back")).toBeDisabled();
      await expect.element(toGitHub).not.toBeInTheDocument();
      await expect
        .element(dialog.getByRole("link", { name: "Look for it on GitHub" }))
        .toHaveAttribute(
          "href",
          "https://github.com/ExtraHighEffort-Labs/codeQomposer/issues?q=is%3Aissue+author%3Akai",
        );
    }
    await expect.element(button("Submit report")).toBeEnabled();
  }
  // As a reload: only what is stored on this device is left.
  closeIssueReport();
  await using _app = await openApp();
  await openFromPalette();
  await expect.element(dialog.getByText(/will not post it twice/)).toBeVisible();
  answer = Effect.fail(new IssueReportError({ reason: "signed-out", detail: "Not connected." }));
  await button("Submit report").click();
  await expect.element(dialog.getByText(/could not check for the report/)).toBeVisible();
  await expect.element(toGitHub).not.toBeInTheDocument();
  answer = Effect.succeed({ url: ISSUE });
  await button("Submit report").click();
  await expect.element(dialog.getByRole("link", { name: ISSUE })).toBeVisible();
  expect(fake.sent).toHaveLength(3);
  expect(fake.sent[2]).toEqual(fake.sent[0]);
  expect(fake.sent[1]).toEqual(fake.sent[0]);
});

it.each([
  { server: "a server without a GitHub account", account: null },
  { server: "a server older than reports", account: "kai", supported: false },
  { server: "a read-only client", account: "kai", readOnly: true },
])("hands the report to GitHub's form on $server", async (options) => {
  await page.viewport(390, 800);
  using fake = setup(options);
  // A real click would open GitHub in a new tab.
  const stay = (event: MouseEvent) => {
    if ((event.target as Element).closest('a[target="_blank"]')) event.preventDefault();
  };
  document.addEventListener("click", stay, { capture: true });
  fake.defer(() => document.removeEventListener("click", stay, { capture: true }));
  await using _app = await openApp();
  await page.getByRole("button", { name: "Report a problem" }).click();
  await page.getByLabelText("Title").fill("Tab & stop?");
  await page.getByLabelText("What happened?").fill("It #stopped");
  await page.getByLabelText("Steps to reproduce (optional)").fill("1. Open");
  await page.getByRole("button", { name: "Preview report" }).click();
  const next = page.getByRole("link", { name: "Continue on GitHub" });
  await expect.element(next).toBeVisible();
  const shown = document.querySelector("[role=dialog] section pre")?.textContent;
  expect(shown).toContain("## Steps to reproduce\n\n1. Open\n\n## Diagnostics");
  const target = new URL((next.element() as HTMLAnchorElement).href);
  expect(target.origin + target.pathname).toBe(
    "https://github.com/ExtraHighEffort-Labs/codeQomposer/issues/new",
  );
  expect([...target.searchParams]).toEqual([
    ["template", "in-app-report.yml"],
    ["title", "Tab & stop?"],
    ["report", shown],
  ]);
  await next.click();
  await expect.element(page.getByText(/posted only after you submit it there/)).toBeVisible();
  expect(fake.sent).toEqual([]);
  expect(fake.accountReads).toHaveBeenCalledTimes(options.account === null ? 1 : 0);
  // Connecting GitHub helps only where that is what is missing.
  expect(page.getByRole("link", { name: "Settings, Source Control" }).elements()).toHaveLength(
    options.account === null ? 1 : 0,
  );

  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByLabelText("What happened?").fill("long ".repeat(2_000));
  await page.getByRole("button", { name: "Preview report" }).click();
  await expect.element(page.getByRole("button", { name: "Copy report" })).toBeVisible();
  const short = new URL((next.element() as HTMLAnchorElement).href);
  expect([...short.searchParams.keys()]).toEqual(["template", "title"]);
  await page.getByRole("button", { name: "I posted it" }).click();
  await page.getByRole("button", { name: "Report a problem" }).click();
  await expect.element(page.getByLabelText("Title")).toHaveValue("");
});
