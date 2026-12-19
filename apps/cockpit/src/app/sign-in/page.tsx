import { humanizeAuthError, isGoogleOAuthConfigured } from "../../lib/auth-helpers";
import { SignInForm } from "./sign-in-form";

export const dynamic = "force-dynamic";

export default async function SignInPage(props: {
  readonly searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const resolved = props.searchParams ? await props.searchParams : {};
  const rawErr = resolved["error"];
  const errCode = Array.isArray(rawErr) ? rawErr[0] : rawErr;
  const googleEnabled = isGoogleOAuthConfigured(process.env);
  return <SignInForm googleEnabled={googleEnabled} initialError={humanizeAuthError(errCode)} />;
}
