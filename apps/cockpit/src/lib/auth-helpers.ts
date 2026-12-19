export function isGoogleOAuthConfigured(env: Record<string, string | undefined>): boolean {
  const hasServerCreds = Boolean(
    env["GOOGLE_CLIENT_ID"]?.trim() && env["GOOGLE_CLIENT_SECRET"]?.trim(),
  );
  return hasServerCreds || env["NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED"]?.trim() === "1";
}

/**
 * Validates that an OAuth authorization redirect URL is either HTTPS or same-origin HTTP (local dev).
 * Rejects `javascript:`, `data:`, and untrusted plaintext HTTP URLs.
 */
export function isSafeOAuthRedirectUrl(raw: unknown, currentOrigin: string): raw is string {
  if (typeof raw !== "string" || raw.trim().length === 0) return false;
  try {
    const parsed = new URL(raw, currentOrigin);
    if (parsed.protocol === "https:") return true;
    if (parsed.protocol === "http:") {
      const originUrl = new URL(currentOrigin);
      return parsed.origin === originUrl.origin;
    }
    return false;
  } catch {
    return false;
  }
}

export function humanizeAuthError(code: string | null | undefined): string | null {
  const normalized = code?.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === "account_not_linked") {
    return "This email already has a password account that is not linked to Google yet. Sign in with your email and password, or verify the account email to enable Google linking.";
  }
  if (normalized === "access_denied") {
    return "Google sign-in was canceled or denied.";
  }
  if (normalized === "state_mismatch" || normalized === "oauth_code_missing") {
    return "Google sign-in session expired. Please try again.";
  }
  if (normalized === "unable_to_create_user") {
    return "Unable to complete Google sign-in for this account.";
  }
  return "Sign-in could not be completed. Please try again.";
}
