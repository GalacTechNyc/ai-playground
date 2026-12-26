import { isMock } from "@/lib/backend";
import { worldSpaces } from "@/lib/backend/supabase";
import { serializeWorldSpaces } from "@/lib/world/spaces";
import { json } from "@/lib/api";

export const dynamic = "force-dynamic";
export async function GET() {
  try { return json(serializeWorldSpaces(isMock ? [] : await worldSpaces())); }
  catch { return json({error:{code:"SPACES_UNAVAILABLE",message:"World spaces are unavailable",retryable:true}},503); }
}
