"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CardContent, CardHeader, Input, Label } from "@archwayai/ui/ui";
import { cockpitApi } from "../../lib/api";
import { isSafeOAuthRedirectUrl } from "../../lib/auth-helpers";

export interface SignInFormProps {
  readonly googleEnabled: boolean;
  readonly initialError?: string | null;
}

export function SignInForm({ googleEnabled, initialError = null }: SignInFormProps) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [googlePending, setGooglePending] = useState(false);
  const [error, setError] = useState<string | null>(initialError);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await cockpitApi.signIn(email, password);
      router.push("/requests");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
    }
  }

  async function onGoogleSignIn() {
    setError(null);
    setGooglePending(true);
    try {
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      const res = await cockpitApi.signInWithGoogle("/requests", "/sign-in");
      if (res.url && isSafeOAuthRedirectUrl(res.url, origin)) {
        window.location.assign(res.url);
        return;
      }
      if (!res.redirect) {
        router.push("/requests");
        return;
      }
      setError("Google sign-in returned an unexpected redirect URL.");
      setGooglePending(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Google sign-in failed");
      setGooglePending(false);
    }
  }

  return (
    <div className="mx-auto max-w-sm py-10">
      <Card>
        <CardHeader>
          <h1 className="text-lg font-semibold tracking-tight text-ds-foreground">
            Sign in to Action Ledger
          </h1>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {googleEnabled ? (
            <>
              <Button
                type="button"
                variant="secondary"
                disabled={googlePending}
                onClick={() => void onGoogleSignIn()}
                className="w-full justify-center gap-2"
              >
                <svg
                  aria-hidden="true"
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  className="shrink-0"
                >
                  <path
                    fill="currentColor"
                    d="M21.35 11.1h-9.18v2.98h5.27c-.23 1.48-1.69 4.35-5.27 4.35-3.17 0-5.76-2.62-5.76-5.85s2.59-5.85 5.76-5.85c1.81 0 3.02.77 3.71 1.43l2.53-2.44C16.79 4.2 14.69 3.25 12.17 3.25 7.1 3.25 3 7.35 3 12.42s4.1 9.17 9.17 9.17c5.29 0 8.8-3.72 8.8-8.95 0-.6-.07-1.06-.15-1.54Z"
                  />
                </svg>
                {googlePending ? "Redirecting to Google..." : "Continue with Google"}
              </Button>
              <div className="flex items-center gap-3 text-xs text-ds-muted">
                <span className="h-px flex-1 bg-ds-line" />
                <span>or continue with email</span>
                <span className="h-px flex-1 bg-ds-line" />
              </div>
            </>
          ) : null}

          <form onSubmit={(e) => void onSubmit(e)} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            {error ? <p className="text-xs text-ds-danger">{error}</p> : null}
            <Button type="submit" variant="primary">
              Sign in
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
