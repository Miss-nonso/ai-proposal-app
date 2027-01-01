import { connection } from "next/server";
import { respondToLink } from "@/lib/links/open";
import { parseClientAnswer } from "@/lib/links/response";

const SHOWN = new Set(["recorded", "already", "invalid", "busy", "error"]);

/** The client's Accept / Decline from the proposal link. Posts back to the page with ?answered=… (no JavaScript needed). */
export async function POST(req: Request, ctx: RouteContext<"/p/[token]/respond">) {
  await connection();
  const { token } = await ctx.params;
  const back = new URL(`/p/${encodeURIComponent(token)}`, req.url);
  let result = "invalid";
  try {
    const form = Object.fromEntries((await req.formData()).entries());
    const answer = parseClientAnswer(form);
    if (answer) result = await respondToLink(token, answer, req.headers.get("user-agent"));
  } catch {
    result = "invalid";
  }
  // not_found and the link statuses (expired, replaced, revoked, …): the page itself explains those.
  back.searchParams.set("answered", SHOWN.has(result) ? result : result === "not_found" ? "error" : "closed");
  back.hash = "answer";
  return Response.redirect(back, 303);
}
