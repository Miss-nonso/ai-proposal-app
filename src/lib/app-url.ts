/**
 * Absolute link into the app, built from the origin of APP_BASE_URL only.
 * Any path or query in the setting is ignored (e.g. "https://x.app/login" → "https://x.app/p/…"),
 * so a mistyped base URL can't put a wrong prefix into a frozen client email.
 */
export function appUrl(baseUrl: string, path: string): string {
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${new URL(baseUrl).origin}${p}`;
}
