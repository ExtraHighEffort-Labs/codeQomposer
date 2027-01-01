/* oxlint-disable t3code/no-untranslated-copy -- Development-only fixture values mirror the five approved examples. */
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { useState } from "react";
import { FirstLightInstall } from "./FirstLightInstall";
import { FirstLightWelcome } from "./FirstLightWelcome";
import { FirstLightAgentList } from "./FirstLightAgents";
import { FirstLightMaintenance } from "./FirstLightMaintenance";
import { FirstLightShell, type FirstLightStep } from "./FirstLightShell";

const profile = {
  machine: "HomeStudio",
  user: "Alex",
  projects: [
    { id: "pier", name: "North Pier", chats: 9 },
    { id: "glass", name: "Glasshouse", chats: 6 },
    { id: "fjord", name: "Fjord", chats: 3 },
  ],
  draftCount: 1,
  resume: {
    title: "Keep the guest count",
    branch: "fix/guest-count",
    draft: "Check the sold-out dates too.",
  },
};
const claude = ProviderInstanceId.make("claudeAgent");
const codex = ProviderInstanceId.make("codex");

export default function FirstLightDemo({
  step,
  go,
}: {
  step: FirstLightStep;
  go: (step?: FirstLightStep) => void;
}) {
  const [selected, setSelected] = useState(claude);
  const [ready, setReady] = useState(false);
  const [alternate, setAlternate] = useState(false);
  const rollback = step === 5;
  return (
    <FirstLightShell
      step={step}
      onClose={() => go()}
      onMinimize={() => go()}
      onMaximize={() =>
        void (
          document.fullscreenElement
            ? document.exitFullscreen()
            : document.documentElement.requestFullscreen()
        ).catch(() => undefined)
      }
    >
      {step === 1 ? (
        <FirstLightInstall
          info={{
            version: "0.0.031a",
            machine: profile.machine,
            user: profile.user,
            location: {
              directory: alternate
                ? "D:\\Apps\\codeQomposer"
                : "C:\\Users\\Alex\\AppData\\Local\\Programs\\codeQomposer",
              label: alternate ? "Apps / codeQomposer" : "Programs / codeQomposer",
              base: alternate ? "D:\\" : "%LOCALAPPDATA%",
              freeBytes: 46 * 1024 ** 3,
              fixed: false,
            },
            downloadBytes: 284 * 1024 ** 2,
            installedBytes: 812 * 1024 ** 2,
            sha256: "3f9a0c41d87e22b691c05ae37f14b9d206e8c37a4d51f0b98a2e61dc95b7e40c",
            verified: true,
            checksumsPresent: true,
            startMenu: true,
            desktop: false,
          }}
          busy={false}
          onInstall={() => go(2)}
          onChangeLocation={() => setAlternate(!alternate)}
          onCancel={() => go()}
        />
      ) : step === 2 ? (
        <FirstLightWelcome profile={profile} onContinue={() => go(3)} />
      ) : step === 3 ? (
        <FirstLightAgentList
          machine={profile.machine}
          user={profile.user}
          selectedId={selected}
          alternativeId={selected === claude ? codex : claude}
          agents={[
            {
              instanceId: claude,
              driver: ProviderDriverKind.make("claudeAgent"),
              name: "Claude Code",
              shortName: "Claude",
              account: "Claude Work",
              status: ready ? "ready" : "signIn",
            },
            {
              instanceId: codex,
              driver: ProviderDriverKind.make("codex"),
              name: "Codex",
              account: "Main",
              status: "ready",
            },
          ]}
          onSelect={setSelected}
          onPrimary={(agent) => (agent.status === "ready" ? go(4) : setReady(true))}
          onMore={() => go()}
        />
      ) : (
        <FirstLightMaintenance
          mode={rollback ? "rollback" : "update"}
          profile={profile}
          activeRuns={0}
          draftsSaved
          busy={false}
          onCancel={() => go()}
          onConfirm={() => go(rollback ? 4 : 5)}
          review={{
            current: rollback ? "0.0.031b" : "0.0.031a",
            target: rollback ? "0.0.031a" : "0.0.031b",
            date: rollback ? "Feb 17, 2027" : "Feb 16, 2027",
            currentDate: rollback ? "Feb 16" : "Feb 9",
            targetDate: rollback ? "Feb 9" : "Feb 16",
            notes: [
              {
                title: "Large chats reopen faster",
                detail: "The latest messages load first, so you can start reading sooner.",
              },
              {
                title: "Preview keeps your place",
                detail: "It returns to the same scroll position after a reload.",
              },
            ],
            verified: true,
            retained: true,
            compatible: true,
          }}
        />
      )}
    </FirstLightShell>
  );
}
