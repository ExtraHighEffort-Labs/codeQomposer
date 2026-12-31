import { EnvironmentId, ProjectId, type StudioSendInput } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  editStudioDraft,
  readStudioDraft,
  sendStudioDraft,
  studioDraftKey,
} from "./studioComposerDraft";

const environmentId = EnvironmentId.make("environment");
const composer = {};

function room(project: string) {
  const projectId = ProjectId.make(project);
  const key = studioDraftKey(environmentId, projectId);
  const inputs: StudioSendInput[] = [];
  const send = (onSend: () => Promise<boolean>) =>
    sendStudioDraft(key, {
      projectId,
      composer,
      onSend: (input) => {
        inputs.push(input);
        return onSend();
      },
    });
  return { key, inputs, send };
}

it("keeps a failed message and its ID until it arrives, and gives an edited one a new ID", async () => {
  const { key, inputs, send } = room("retry");
  editStudioDraft(key, { text: "Ship it" });
  await send(async () => false);
  expect(readStudioDraft(key)).toMatchObject({ text: "Ship it", failedIn: composer });
  await send(() => Promise.reject(new Error("offline")));
  editStudioDraft(key, { text: "Ship it today" });
  expect(readStudioDraft(key).failedIn).toBeUndefined();
  await send(async () => true);
  expect(readStudioDraft(key)).toEqual({ text: "", notes: [] });
  editStudioDraft(key, { text: "Ship it today" });
  await send(async () => true);

  const [first, retry, edited, repeated] = inputs.map(({ requestId }) => requestId);
  expect(retry).toBe(first);
  expect(new Set([first, edited, repeated]).size).toBe(3);
});

it("clears only the draft that was sent", async () => {
  const [mine, other] = [room("mine"), room("other")];
  const answer = Promise.withResolvers<boolean>();
  editStudioDraft(mine.key, { text: "First" });
  editStudioDraft(other.key, { text: "Elsewhere" });
  const sent = mine.send(() => answer.promise);
  await mine.send(async () => true);
  editStudioDraft(mine.key, { text: "Second" });
  answer.resolve(true);
  await sent;
  expect(mine.inputs.map(({ text }) => text)).toEqual(["First"]);
  expect(readStudioDraft(mine.key)).toEqual({ text: "Second", notes: [] });
  expect(readStudioDraft(other.key).text).toBe("Elsewhere");
});
