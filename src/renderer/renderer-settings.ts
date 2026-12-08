import type { AppSettings } from '@shared/types';
import { subscribeStore } from './store-core';
import { getUiSliceSnapshot, setSettings } from './store-ui';
import { buildThemeVars, getTheme } from './themes';

export async function initializeRendererSettings(): Promise<void> {
  const style = document.documentElement.style;
  let previous: AppSettings | undefined;
  function applyRootStyles() {
    const { settings } = getUiSliceSnapshot();
    if (settings === previous) return;

    if (settings.interfaceFontFamily !== previous?.interfaceFontFamily) {
      style.setProperty('--font-interface', settings.interfaceFontFamily);
    }
    if (settings.fontFamily !== previous?.fontFamily) {
      style.setProperty('--font-mono', settings.fontFamily);
    }
    if (settings.themeName !== previous?.themeName) {
      for (const [name, value] of Object.entries(buildThemeVars(getTheme(settings.themeName)))) {
        style.setProperty(name, value);
      }
    }
    previous = settings;
  }

  subscribeStore(applyRootStyles);
  let receivedUpdate = false;
  window.shelfApi.settings.onChanged(settings => {
    receivedUpdate = true;
    setSettings(settings);
  });
  try {
    const settings = await window.shelfApi.settings.load();
    if (!receivedUpdate) setSettings(settings);
  } catch (error) {
    console.error('Could not load renderer settings', error);
  }
  applyRootStyles();
}
