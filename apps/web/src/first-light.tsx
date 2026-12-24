import "./i18n/initializeI18n";
import { createRoot } from "react-dom/client";
import { useState } from "react";
import { GTProvider, useGT } from "gt-react";
import { FirstLightInstall } from "./components/firstLight/FirstLightInstall";
import { FirstLightShell } from "./components/firstLight/FirstLightShell";
import type {
  SetupInfo,
  SetupChoice,
  SetupLocation,
} from "./components/firstLight/firstLightTypes";

interface Installer {
  inspect(): Promise<SetupInfo>;
  browse(): Promise<SetupLocation | null>;
  confirm(choice: SetupChoice): Promise<boolean>;
  control(action: "minimize" | "maximize" | "cancel"): void;
}

function InstallWindow({ setup, initial }: { setup: Installer; initial: SetupInfo }) {
  const gt = useGT();
  const [info, setInfo] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const cancel = () => setup.control("cancel");
  const run = async (choice?: SetupChoice) => {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      if (choice) {
        if (!(await setup.confirm(choice))) setError(true);
      } else {
        const location = await setup.browse();
        if (location) setInfo({ ...info, location });
      }
    } catch {
      setError(true);
    }
    setBusy(false);
  };
  return (
    <FirstLightShell
      step={1}
      busy={busy}
      onClose={cancel}
      onMinimize={() => setup.control("minimize")}
      onMaximize={() => setup.control("maximize")}
    >
      <FirstLightInstall
        info={info}
        onChangeLocation={() => void run()}
        onInstall={(choice) => void run(choice)}
        onCancel={cancel}
        busy={busy}
      />
      {error && (
        <p role="alert" data-install-error="">
          {gt`Check the installation folder, free space and the checksum beside the download.`}
        </p>
      )}
    </FirstLightShell>
  );
}

const setup = (window as Window & { firstLightSetup?: Installer }).firstLightSetup;
const mount = document.getElementById("root");
if (setup && mount) {
  const root = createRoot(mount);
  setup
    .inspect()
    .then((initial) => {
      root.render(
        <GTProvider locale="en" translations={{ en: {} }}>
          <InstallWindow initial={initial} setup={setup} />
        </GTProvider>,
      );
    })
    .catch(() => setup.control("cancel"));
}
