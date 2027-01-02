import { EnvironmentId, ProjectId, type StudioSendInput } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  editStudioDraft,
  prefillStudioDraft,
  readStudioDraft,
  sendStudioDraft,
  type StudioDraftFiles,
  studioDraftKey,
} from "./studioComposerDraft";

const environmentId = EnvironmentId.make("environment");
const composer = {};

function room(project: string) {
  const projectId = ProjectId.make(project);
  const key = studioDraftKey(environmentId, projectId);
  const inputs: StudioSendInput[] = [];
  const send = (
    onSend: () => Promise<boolean>,
    targetRoleId = "lead-dev",
    files?: StudioDraftFiles,
  ) =>
    sendStudioDraft(key, {
      projectId,
      composer,
      targetRoleId,
      files,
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

it("keeps the chosen role after a send, and gives a redirected retry a new ID", async () => {
  const { key, inputs, send } = room("target");
  editStudioDraft(key, { text: "Ship it", targetRoleId: "reviewer" });
  await send(async () => false, "reviewer");
  await send(async () => true, "ui-designer");
  expect(inputs.map(({ targetRoleId }) => targetRoleId)).toEqual(["reviewer", "ui-designer"]);
  expect(inputs[1]?.requestId).not.toBe(inputs[0]?.requestId);
  expect(readStudioDraft(key)).toEqual({ text: "", notes: [], targetRoleId: "reviewer" });
});

it("replaces a prefill nobody edited, and never what the person wrote or tried to send", async () => {
  const { key, send } = room("prefill");
  const text = () => readStudioDraft(key).text;
  prefillStudioDraft(key, "Revise D1: ");
  prefillStudioDraft(key, "Change this in Version 2: ");
  expect(text()).toBe("Change this in Version 2: ");

  editStudioDraft(key, { text: "Smaller header" });
  prefillStudioDraft(key, "Revise D1: ");
  prefillStudioDraft(key, "Revise D2: ");
  expect(text()).toBe("Revise D2: Smaller header");

  editStudioDraft(key, { text: "Revise D2: Smaller header and footer" });
  prefillStudioDraft(key, "Revise D3: ");
  expect(text()).toBe("Revise D3: Revise D2: Smaller header and footer");

  await send(async () => false);
  prefillStudioDraft(key, "Revise D4: ");
  expect(text()).toBe("Revise D4: Revise D3: Revise D2: Smaller header and footer");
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

it("posts files alone once the host holds them, under one ID, and gives them up only once sent", async () => {
  const { key, inputs, send } = room("files");
  const released: string[] = [];
  let uploads = 0;
  const upload = async () => [
    {
      draftId: "shot",
      attachment: {
        type: "image" as const,
        id: `pending-${++uploads}`,
        name: "shot.png",
        mimeType: "image/png",
        sizeBytes: 3,
      },
    },
  ];
  const files = (collect: StudioDraftFiles["collect"]): StudioDraftFiles => ({
    collect,
    sent: (ids) => released.push(...ids),
  });
  const accept = async () => true;

  const waiting = Promise.withResolvers<"cancelled">();
  const calledOff = send(
    accept,
    "lead-dev",
    files(() => waiting.promise),
  );
  expect(readStudioDraft(key)).toMatchObject({ sending: true, uploading: true });
  waiting.resolve("cancelled");
  expect(await calledOff).toBe(false);
  expect(readStudioDraft(key).failedIn).toBeUndefined();

  await send(
    accept,
    "lead-dev",
    files(async () => "failed"),
  );
  expect(readStudioDraft(key)).toMatchObject({ sending: false, failedIn: composer });
  expect(inputs).toEqual([]);

  // The answer was lost on the way, so the host may have the message already.
  await send(() => Promise.reject(new Error("offline")), "lead-dev", files(upload));
  expect(released).toEqual([]);
  await send(accept, "lead-dev", files(upload));
  expect(inputs.map(({ text, attachments }) => [text, attachments?.[0]?.id])).toEqual([
    ["", "pending-1"],
    ["", "pending-2"],
  ]);
  expect(inputs[1]?.requestId).toBe(inputs[0]?.requestId);
  expect(released).toEqual(["shot"]);
  expect(readStudioDraft(key)).toEqual({ text: "", notes: [] });
});
