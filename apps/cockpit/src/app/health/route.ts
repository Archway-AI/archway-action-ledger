import { handleActionLedgerRequest } from "../../lib/server-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handleActionLedgerRequest;
