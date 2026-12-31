import { useEffect, useRef } from "react";

export const signOutPath = "/cdn-cgi/access/logout";
export type SignedOutReason = "signed-out" | "no-email" | "unavailable";

const messages: Record<SignedOutReason, string> = {
  "signed-out": "You’re signed out, or your sign-in has expired.",
  "no-email":
    "Your sign-in doesn’t include an email address, so the app can’t tell who you are. Sign out, then sign in with your own account.",
  unavailable: "The app can’t be reached at the moment.",
};

export function SignedOut({ reason }: { reason: SignedOutReason }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <section className="login panel">
      <h1 ref={heading} tabIndex={-1}>
        Household maintenance
      </h1>
      <p role="status">{messages[reason]}</p>
      {/* Cloudflare Access only asks for a sign-in when a page loads. */}
      <button
        className="primary"
        onClick={() => {
          if (reason === "no-email") window.location.assign(signOutPath);
          else window.location.reload();
        }}
      >
        {reason === "signed-out"
          ? "Sign in again"
          : reason === "no-email"
            ? "Sign out"
            : "Try again"}
      </button>
    </section>
  );
}
