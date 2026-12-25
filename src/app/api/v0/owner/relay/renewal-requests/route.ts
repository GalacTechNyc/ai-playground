import { NextRequest } from "next/server";
import { json } from "@/lib/api";
import { ownerFromRequest } from "@/lib/backend";
import { listRenewalRequests } from "@/lib/relay/renewalQueue";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const owner = await ownerFromRequest(req);
  if (!owner) return json({ error: "Unauthorized" }, 401);
  return json({ version: "v0", requests: listRenewalRequests() }, 200);
}
