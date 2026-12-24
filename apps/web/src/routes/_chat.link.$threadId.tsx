import { createFileRoute } from "@tanstack/react-router";

import { ServerlessThreadLinkView } from "../components/promptLinks/ServerlessThreadLinkView";

// A conversation link that does not name its server; the view finds it and keeps the link's prompt.
function ServerlessThreadLinkRoute() {
  const { threadId } = Route.useParams();
  return <ServerlessThreadLinkView key={threadId} threadId={threadId} />;
}

export const Route = createFileRoute("/_chat/link/$threadId")({
  component: ServerlessThreadLinkRoute,
});
