import { contextBridge, ipcRenderer } from 'electron';

const SERVICE_URL = process.env.DESK_OX_SERVICE_URL ?? 'http://127.0.0.1:44700';

contextBridge.exposeInMainWorld('deskOx', {
  serviceHttpUrl: SERVICE_URL,
  toggleFullscreen: (): Promise<boolean> => ipcRenderer.invoke('deskox:toggle-fullscreen'),
  getInfo: (): Promise<{ serviceHttpUrl: string; platform: string; appVersion: string }> =>
    ipcRenderer.invoke('deskox:get-info'),
});
