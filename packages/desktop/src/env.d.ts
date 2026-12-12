import type { AtlasDesktopApi } from '../electron/ipc-types';

declare global {
  const __APP_VERSION__: string;
  interface Window {
    atlasApi: AtlasDesktopApi;
  }
}

export {};
