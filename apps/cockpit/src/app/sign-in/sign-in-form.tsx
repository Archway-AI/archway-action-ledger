"use client";

import { useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { entryPaths } from "../../lib/org-selection";
import { Button, Input, Label } from "@archwayai/ui/ui";
import { useWriteLock } from "../../lib/use-write-lock";
import { ApiError, failure, cockpitApi } from "../../lib/api";
import { isSafeOAuthRedirectUrl } from "../../lib/auth-helpers";

export interface SignInFormProps {
  readonly googleEnabled: boolean;
  readonly initialError?: string | null;
}

export function SignInForm({ googleEnabled, initialError = null }: SignInFormProps) {
  const lock = useWriteLock();
  const router = useRouter();
  const { page, choice, signInHref } = entryPaths(useSearchParams());
  const destination = page + choice;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [googlePending, setGooglePending] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState<string | null>(initialError);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!lock.acquire()) return;
    setInvalid(false);
    setError(null);
    try {
      await cockpitApi.signIn(email, password);
      router.replace(destination);
    } catch (err) {
      setInvalid(err instanceof ApiError && err.status === 401);
      setError(failure(err, "sign in"));
    } finally {
      lock.release();
    }
  }

  async function onGoogleSignIn() {
    if (!lock.acquire()) return;
    setError(null);
    setInvalid(false);
    setGooglePending(true);
    try {
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      const res = await cockpitApi.signInWithGoogle(destination, signInHref);
      if (res.url && isSafeOAuthRedirectUrl(res.url, origin)) {
        window.location.assign(res.url);
        return;
      }
      if (!res.redirect) {
        router.replace(destination);
        return;
      }
      setError("Google sign-in returned an unexpected redirect URL.");
    } catch (err) {
      setError(failure(err, "sign in with Google"));
    }
    lock.release();
    setGooglePending(false);
  }

  return (
    <div className="w-full">
      <div className="text-center mb-5">
        <h1 className="text-lg font-semibold tracking-tight text-ds-foreground">
          Sign in to Action Ledger
        </h1>
      </div>
      <div className="flex flex-col gap-4">
        {googleEnabled ? (
          <Button
            type="button"
            variant="secondary"
            disabled={googlePending}
            onClick={() => void onGoogleSignIn()}
            className="h-10 w-full justify-center gap-2"
          >
            {googlePending ? "Redirecting to Google..." : "Continue with Google"}
          </Button>
        ) : null}

        <form onSubmit={(e) => void onSubmit(e)} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="email">Email</Label>
            <Input
              autoComplete="username"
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
              autoComplete="current-password"
              aria-invalid={invalid}
              id="password"
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          {error ? (
            <p role="alert" className="text-[0.8125rem] text-ds-danger">
              {error}
            </p>
          ) : null}
          <Button className="h-10" type="submit" variant="primary" disabled={googlePending}>
            Sign in
          </Button>
        </form>
      </div>
    </div>
  );
}
