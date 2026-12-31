import { connection } from "next/server";
import { requestNewLink } from "@/lib/links/open";

/** "Request an updated proposal" from an expired link: alerts the owner (at most once a day). */
export async function POST(req: Request, ctx: RouteContext<"/p/[token]/request">) {
  await connection();
  const { token } = await ctx.params;
  const result = await requestNewLink(token, req.headers.get("user-agent"));
  const back = new URL(`/p/${encodeURIComponent(token)}`, req.url);
  if (result === "requested" || result === "already") back.searchParams.set("requested", result);
  return Response.redirect(back, 303);
}
