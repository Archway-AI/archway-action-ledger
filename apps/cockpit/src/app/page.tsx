import { redirect } from "next/navigation";
import { withOrgParam } from "../lib/org-selection";

type Query = Record<string, string | string[] | undefined>;

export default async function HomePage({ searchParams }: { searchParams: Promise<Query> }) {
  const { org_id, org } = await searchParams;
  if (org_id !== undefined) redirect("/requests?chooseOrg=1");
  redirect(withOrgParam("/requests", typeof org === "string" ? org : null));
}
