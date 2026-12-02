import type { NextRequest } from "next/server";
import { connection } from "next/server";
import { db } from "@/server/db";

/**
 * Cheap change detector for live updates: returns only the outing's version
 * counter (no data). Clients poll this and refresh when it changes.
 */
export async function GET(_req: NextRequest, ctx: RouteContext<"/api/version/[slug]">) {
  await connection();
  const { slug } = await ctx.params;
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(slug)) return Response.json({ error: "not_found" }, { status: 404 });
  const { data } = await db().from("outing").select("version").eq("public_slug", slug).maybeSingle();
  if (!data) return Response.json({ error: "not_found" }, { status: 404 });
  return Response.json(
    { version: (data as { version: number }).version },
    { headers: { "Cache-Control": "no-store" } },
  );
}
