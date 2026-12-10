import { fetchAppVersion } from '../api/StatusApi.js';

export function applyAppVersion(): void {
  fetchAppVersion().then((version) => {
    if (!version) return;

    for (const el of document.querySelectorAll<HTMLElement>('[data-app-version]')) {
      el.textContent = `v${version}`;
    }
  });
}
