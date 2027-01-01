import type { ProviderInstanceId } from "@t3tools/contracts";

/** What the model picker says about one agent, and whether that agent can be picked. */
export interface ProviderNotice {
  readonly message: string;
  readonly blocked: boolean;
}
export type GetProviderNotice = (instanceId: ProviderInstanceId) => ProviderNotice | null;
