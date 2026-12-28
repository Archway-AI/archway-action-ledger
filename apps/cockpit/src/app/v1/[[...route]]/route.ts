import { handleActionLedgerRequest } from "../../../lib/server-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const GET = handleActionLedgerRequest;
export const POST = handleActionLedgerRequest;
export const PUT = handleActionLedgerRequest;
export const PATCH = handleActionLedgerRequest;
export const DELETE = handleActionLedgerRequest;
export const OPTIONS = handleActionLedgerRequest;
