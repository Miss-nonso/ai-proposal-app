/** Only a path on this site. Parsed as a URL, so tricks like "/\t/evil.com" can't leave it. */
export function safeNextPath(next: string | undefined): string {
  if (!next || !next.startsWith("/")) return "/";
  let url: URL;
  try {
    url = new URL(next, "http://app.invalid");
  } catch {
    return "/";
  }
  if (url.origin !== "http://app.invalid") return "/";
  if (url.pathname.startsWith("/login") || url.pathname.startsWith("/auth/")) return "/";
  return url.pathname + url.search;
}
