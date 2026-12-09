import type { AtlasDesktopApi } from '../electron/ipc-types';

declare global {
  interface Window {
    atlasApi: AtlasDesktopApi;
  }
}

export {};
