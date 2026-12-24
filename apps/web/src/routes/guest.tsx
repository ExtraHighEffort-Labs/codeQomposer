import { createFileRoute, redirect } from "@tanstack/react-router";

import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { GuestPage } from "../components/guest/GuestPage";

export const Route = createFileRoute("/guest")({
  // Guest links reach this page only through the hosted relay tunnel.
  beforeLoad: () => {
    if (!hasCloudPublicConfig()) {
      throw redirect({ to: "/", replace: true });
    }
  },
  component: GuestPage,
});
