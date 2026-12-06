"use client";

import { authClient, authErrorMessage } from "@/lib/auth-client";

/** Google and Apple sign-in, shown only when the server has keys for them. */
export function SocialButtons({
  google,
  apple,
  callbackURL,
  disabled,
  onError,
}: {
  google: boolean;
  apple: boolean;
  callbackURL: string;
  disabled?: boolean;
  onError: (message: string) => void;
}) {
  if (!google && !apple) return null;
  const go = async (provider: "google" | "apple") => {
    const { error } = await authClient.signIn.social({ provider, callbackURL });
    if (error) onError(authErrorMessage(error));
  };
  return (
    <>
      {apple ? (
        <button type="button" className="btn btn-secondary btn-block" disabled={disabled} onClick={() => void go("apple")}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M16.4 12.6c0-2.6 2.1-3.8 2.2-3.9-1.2-1.8-3.1-2-3.7-2-1.6-.2-3.1.9-3.9.9-.8 0-2-.9-3.4-.9-1.7 0-3.3 1-4.2 2.6-1.8 3.1-.5 7.7 1.3 10.2.9 1.2 1.9 2.6 3.2 2.6 1.3-.1 1.8-.8 3.3-.8s2 .8 3.4.8c1.4 0 2.3-1.3 3.1-2.5 1-1.4 1.4-2.8 1.4-2.9-.1 0-2.7-1-2.7-4.1ZM13.9 4.9c.7-.9 1.2-2 1-3.2-1 .1-2.3.7-3 1.6-.7.8-1.2 2-1.1 3.1 1.2.1 2.3-.6 3.1-1.5Z" />
          </svg>
          Continue with Apple
        </button>
      ) : null}
      {google ? (
        <button type="button" className="btn btn-secondary btn-block" disabled={disabled} onClick={() => void go("google")}>
          <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
            <path fill="#4285F4" d="M23 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.2a5.3 5.3 0 0 1-2.3 3.5v2.9h3.7c2.2-2 3.4-5 3.4-8.5Z" />
            <path fill="#34A853" d="M12 23.5c3.1 0 5.7-1 7.6-2.8l-3.7-2.9c-1 .7-2.4 1.1-3.9 1.1-3 0-5.5-2-6.4-4.7H1.8v3A11.5 11.5 0 0 0 12 23.5Z" />
            <path fill="#FBBC05" d="M5.6 14.2a6.9 6.9 0 0 1 0-4.4v-3H1.8a11.5 11.5 0 0 0 0 10.4l3.8-3Z" />
            <path fill="#EA4335" d="M12 5.1c1.7 0 3.2.6 4.4 1.7l3.3-3.3A11.5 11.5 0 0 0 1.8 6.8l3.8 3C6.5 7.1 9 5.1 12 5.1Z" />
          </svg>
          Continue with Google
        </button>
      ) : null}
    </>
  );
}
