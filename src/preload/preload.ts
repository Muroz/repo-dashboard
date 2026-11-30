import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC_CHANNELS, type RepoDashboardApi, type ScanEvent } from '../shared/types';

const api: RepoDashboardApi = {
  startScan() {
    ipcRenderer.send(IPC_CHANNELS.scanStart);
  },
  onScanEvent(listener) {
    // Wrap the listener so the renderer never sees the IpcRendererEvent,
    // which would give it access to `sender`.
    const handler = (_event: IpcRendererEvent, scanEvent: ScanEvent) => listener(scanEvent);
    ipcRenderer.on(IPC_CHANNELS.scanEvent, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.scanEvent, handler);
    };
  },
  getListPrefs() {
    return ipcRenderer.invoke(IPC_CHANNELS.settingsGet);
  },
  updateListPrefs(patch) {
    return ipcRenderer.invoke(IPC_CHANNELS.settingsUpdate, patch);
  },
};

contextBridge.exposeInMainWorld('repoDashboard', api);
