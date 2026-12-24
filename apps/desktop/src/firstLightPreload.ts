import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("firstLightSetup", {
  inspect: () => ipcRenderer.invoke("setup:inspect"),
  browse: () => ipcRenderer.invoke("setup:browse"),
  confirm: (choice: unknown) => ipcRenderer.invoke("setup:confirm", choice),
  control: (action: string) => ipcRenderer.send("setup:control", action),
});
