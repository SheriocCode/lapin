/**
 * The interface's entry. On the desktop the user's settings kept in their folder go back into the page's storage first
 * (app/userSettings.ts, decision 470): the app's modules read that storage as they load, so they load after it (boot.tsx).
 * Then, on the desktop only, the interface plug-ins of the extensions the engine loaded (platform/extensions/host.ts,
 * docs/plan-extension-modules.md §3.1): before boot, because the module list is made once, when boot imports it. The
 * browser edition loads none, and its build leaves the loader out (the condition is a constant there).
 */
import { restoreUserSettings } from './app/userSettings';
import { paintTheme, setStage, showAppVersion } from './app/splash';
import { reloadPrefs, startTheme } from './app/prefs';
import { decideSafeMode, resetIfAsked } from './app/safeMode';

const plugins = (): Promise<void> => (import.meta.env.VITE_ENGINE === 'worker'
  ? Promise.resolve()
  : import('./platform/extensions/host').then((h) => h.loadExtensionPlugins()));

// The startup splash (index.html, app/splash.ts) is up from the page's first paint; here it gets the version, the kept theme and its first step.
if (import.meta.env.VITE_LAPIN_AGENTS === '1') {
  // Only seed missing preferences. An existing Lapin profile always wins.
  if (localStorage.getItem('lapin.prefs') == null) localStorage.setItem('lapin.prefs', JSON.stringify({ theme: 'graphite' }));
}
void showAppVersion();
// Safe mode (report 172, app/safeMode.ts): decided once the desktop's settings are back, before anything reads them; then no
// extension plug-ins, and the workspace's settings read as Lapin's defaults for this run.
let safe = false;
async function launch() {
  await restoreUserSettings().catch(() => undefined)
  if (import.meta.env.VITE_LAPIN_AGENTS === '1' && '__TAURI_INTERNALS__' in window) {
    const { prepareStudio } = await import('./app/ProjectWindow')
    await prepareStudio()
  }
  resetIfAsked();
  safe = await decideSafeMode(!new URLSearchParams(location.search).has('pane')).catch(() => false);
  reloadPrefs();
  paintTheme(startTheme());
  setStage('modules');
  if (!safe) await plugins().catch((e: unknown) => { console.warn('Extensions: their interfaces were not loaded:', e); });
  await import('./boot');
}
void launch().catch((error: unknown) => {
  const status = document.querySelector('.splash-status')
  if (status) status.textContent = String(error)
});
