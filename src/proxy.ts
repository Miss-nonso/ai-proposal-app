import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isAuthOutage } from "@/lib/auth/outage";

/**
 * Runs before every page request:
 *  1. Refreshes the Supabase session and writes updated cookies back.
 *  2. Sends signed-out visitors to /login.
 *
 * This is a convenience gate, not the security boundary. Every page, server
 * action and route handler checks the user and role again on the server, and
 * row-level security checks again in the database.
 */
// Cron endpoints check their own bearer secret. Private proposal links (/p/<token>)
// are for clients: the token is the credential, checked in the database.
const PUBLIC_PATHS = ["/login", "/api/health", "/api/cron", "/p"];

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    return new NextResponse("Service is not configured.", { status: 503 });
  }

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
      },
    },
  });

  // getClaims() verifies the JWT and refreshes an expired session. If Auth
  // can't be reached, don't send the visitor to sign in: the page checks again
  // and shows "try again" (this gate is a convenience, not the security boundary).
  const { data, error } = await supabase.auth.getClaims();
  const signedIn = Boolean(data?.claims?.sub) || (isAuthOutage(error) && request.cookies.getAll().some((c) => c.name.startsWith("sb-")));

  const path = request.nextUrl.pathname;
  const isPublic = PUBLIC_PATHS.some((p) => path === p || path.startsWith(`${p}/`));

  if (!signedIn && !isPublic) {
    if (path.startsWith("/api/")) {
      return NextResponse.json({ error: "Not signed in" }, { status: 401 });
    }
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.search = "";
    if (path !== "/") loginUrl.searchParams.set("next", path);
    const redirect = NextResponse.redirect(loginUrl);
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    return redirect;
  }

  // PDFs shown inside the app's own pages (draft preview, version for review): same origin only.
  const sameOriginFrame = /^\/api\/proposals\/[0-9a-f-]{36}\/(?:preview|versions\/[0-9a-f-]{36}\/pdf)$/i.test(path);
  response.headers.set("X-Frame-Options", sameOriginFrame ? "SAMEORIGIN" : "DENY");
  if (sameOriginFrame) response.headers.set("Content-Security-Policy", "frame-ancestors 'self'");
  response.headers.set("X-Content-Type-Options", "nosniff");
  if (path.startsWith("/p/")) {
    // Never leak the token to other sites, and keep client pages out of search engines.
    response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
    response.headers.set("Cache-Control", "private, no-store");
  } else {
    response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  }
  return response;
}

export const config = {
  matcher: [
    // Everything except Next.js internals and static files.
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|woff2?|ttf)$).*)",
  ],
};
