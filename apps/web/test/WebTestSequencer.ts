import { BaseSequencer, type TestSpecification } from "vite-plus/test/node";

// Round slow CI suites to file equivalents, including one for setup and imports.
// A typical browser file costs about 5s of worker time, a unit file about 3s.
const weights = new Map([
  ["src/components/AppShell.rolesAndKnowledge.app.browser.test.tsx", 16],
  ["src/components/ChatView.browser.test.tsx", 15],
  ["src/components/AppShell.app.browser.test.tsx", 12],
  ["src/components/AppShell.navigationAndLayout.app.browser.test.tsx", 12],
  ["src/components/sidebar/SidebarAttentionBlock.app.browser.test.tsx", 9],
  ["src/components/Sidebar.browser.test.tsx", 8],
  ["src/components/chat/MessagesTimeline.browser.test.tsx", 7],
  ["src/components/chat/RequestTray.app.browser.test.tsx", 7],
  ["src/components/files/AttachmentFilePreview.browser.test.tsx", 6],
  ["src/composerDraftStore.test.ts", 11],
  ["src/components/chat/messageDelivery.test.ts", 7],
  ["src/panelStorage.test.ts", 6],
  ["src/reactCompilerCoverage.test.ts", 5],
]);

export class WebTestSequencer extends BaseSequencer {
  override shard(files: TestSpecification[]) {
    const { shard, root } = this.ctx.config;
    if (!shard || shard.count < 2) return super.shard(files);

    // Each runner must agree even with different discovery order and local caches.
    const ranked = files.map((spec) => {
      const path = spec.moduleId.slice(root.length + 1).replaceAll("\\", "/");
      return { spec, path, weight: weights.get(path) ?? 1 };
    });
    ranked.sort((a, b) => b.weight - a.weight || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    const byProject = new Map<string, number[]>();
    const selected: TestSpecification[] = [];
    for (const { spec, weight } of ranked) {
      const loads: number[] =
        byProject.get(spec.project.name) ?? Array.from({ length: shard.count }, () => 0);
      byProject.set(spec.project.name, loads);
      // The pools run concurrently. Start at opposite ends to separate their longest suites.
      const min = Math.min(...loads);
      const target = spec.pool === "browser" ? loads.indexOf(min) : loads.lastIndexOf(min);
      loads[target] = min + weight;
      if (target === shard.index - 1) selected.push(spec);
    }
    return Promise.resolve(selected);
  }
}
