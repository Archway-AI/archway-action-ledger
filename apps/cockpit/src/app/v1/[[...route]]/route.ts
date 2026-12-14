import { handleActionLedgerRequest } from "../../../lib/server-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function GET(req: Request) {
  return handleActionLedgerRequest(req);
}

export function POST(req: Request) {
  return handleActionLedgerRequest(req);
}

export function PUT(req: Request) {
  return handleActionLedgerRequest(req);
}

export function PATCH(req: Request) {
  return handleActionLedgerRequest(req);
}

export function DELETE(req: Request) {
  return handleActionLedgerRequest(req);
}

export function OPTIONS(req: Request) {
  return handleActionLedgerRequest(req);
}
