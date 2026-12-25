import { isMock } from "@/lib/backend";
import { relayAct, relayView } from "@/lib/backend/supabase";
import { makeRelayJsonHandlers } from "@/lib/relay/json-api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const handlers = makeRelayJsonHandlers({ isMock, view: relayView, act: relayAct });
export const GET = handlers.GET;
export const POST = handlers.POST;
