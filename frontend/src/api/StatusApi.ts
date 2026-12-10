export interface StatusResponse {
  status: string;
  db: string;
  version: string;
}

let versionPromise: Promise<string | null> | null = null;

export function fetchAppVersion(): Promise<string | null> {
  if (!versionPromise) {
    versionPromise = fetch('/api/status')
      .then((res) => res.json() as Promise<Partial<StatusResponse>>)
      .then((body) => (typeof body.version === 'string' ? body.version : null))
      .catch((err) => {
        console.error('Failed to load app version:', err);
        return null;
      });
  }

  return versionPromise;
}
