// DELETE /api/trade/:id - void a trade (the league veto, or a mis-entry).
// Commissioner-gated. Flips trades.voided, which every reader already filters
// on, so ownership and cash unwind through the normal derivation rather than
// through a compensating reverse trade. Refuses when unwinding would strand
// state (a player moved on in a later trade, or dropped since) or would leave
// a manager over budget or over quota - all enforced server-side in
// lib/trade-core.mjs inside the serialising transaction.

import { NextResponse } from "next/server";
import { requireCommissioner } from "@/lib/auth";
import { voidTrade } from "@/lib/trade";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    if (!requireCommissioner(request)) {
      return NextResponse.json(
        { error: "commissioner token required" },
        { status: 401, headers: NO_STORE },
      );
    }
    const { id } = await params;
    const tradeId = Number(id);
    if (!Number.isInteger(tradeId)) {
      return NextResponse.json(
        { error: "trade id must be a whole number" },
        { status: 400, headers: NO_STORE },
      );
    }
    // Reason may ride in the body or as ?reason= (matching the sale-void route).
    let reason: string | undefined;
    try {
      const body = (await request.json()) as Record<string, unknown>;
      if (typeof body?.reason === "string") reason = body.reason;
    } catch {
      const q = new URL(request.url).searchParams.get("reason");
      if (q) reason = q;
    }

    const result = await voidTrade({ tradeId, reason, actor: "commissioner" });
    if (!result.ok) {
      return NextResponse.json(result, { status: 422, headers: NO_STORE });
    }
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (err) {
    console.error("DELETE /api/trade/:id failed:", err);
    return NextResponse.json({ error: "trade void failed" }, { status: 500, headers: NO_STORE });
  }
}
