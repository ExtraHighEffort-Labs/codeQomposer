# Contributing

codeQomposer is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code), in public beta for Windows x64. Bug reports and small fixes are welcome. Review time is limited, so a report or pull request may wait, and following these rules does not guarantee a merge.

## Report a bug

New to the beta? The [tester guide](./TESTING.md) has a five-minute exercise, and the feedback form takes one sentence.

Search [the issues](https://github.com/ExtraHighEffort-Labs/codeQomposer/issues), then open a new one with the steps to reproduce it, what you expected and what happened. Include the version from **Settings → About**. Remove secrets and personal paths from logs and screenshots.

Report security problems privately, as [SECURITY.md](./SECURITY.md) describes. Do not send codeQomposer reports to the T3 Code project.

## Send a pull request

Target the `prod` branch.

<a id="one-problem"></a>

- **One problem per pull request.** Include every change that fix needs across contracts, server, clients, tests and docs. Put cleanup, refactors and a second fix in their own pull requests.
- **Keep it small.** For a new feature or a large change, open an issue and agree on it first.
- **Show that it works.** Say how you found the problem, how you checked the fix and what you saw. UI changes need before and after screenshots, and a short video when the change is about motion or timing. Do not commit them.
- **Keep compatibility names.** Package names, the `t3` command, `T3CODE_*` variables, storage keys and protocol ids stay as they are.

## Set up and check your change

The [development guide](./docs/operations/00_development.md#first-checkout) covers setup. [AGENTS.md](./AGENTS.md) holds the engineering conventions, for people and coding agents alike.

```sh
vp test run <files>
vp run check <paths>
```

Run the tests for what you changed and the static check on the files you touched. Never run a development server against the data of an installed app.

## Forks and branding

The [MIT License](./LICENSE) covers the source code. It does not cover the T3 Code name, wordmark, logos or other branding, which belong to T3 Tools Inc. If you publish your own fork, use your own branding and say clearly that it is unofficial. See [TRADEMARK.md](./TRADEMARK.md).
