import { expect, it } from "vite-plus/test";

import { studioRoomToOpen } from "./studioLink.ts";

const quiet = { id: "quiet", waiting: 0, unread: 0 };
const open = { id: "open", waiting: 0, unread: 0 };
const unread = { id: "unread", waiting: 0, unread: 3 };
const waiting = { id: "waiting", waiting: 1, unread: 0 };

it.each([
  { rooms: [quiet, unread, waiting], current: undefined, opens: "waiting" },
  { rooms: [quiet, open, unread], current: open, opens: "unread" },
  { rooms: [quiet, open], current: open, opens: "open" },
  { rooms: [quiet, open], current: undefined, opens: "quiet" },
])("opens the $opens room of a project with several teams", ({ rooms, current, opens }) => {
  expect(studioRoomToOpen(rooms, current)?.id).toBe(opens);
});
