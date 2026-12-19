"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { accountTitles, type AccountMode, type AccountResult } from "@/lib/account-form";
import { HuntBrand } from "./HuntBrand";

type Props = {
  mode: AccountMode;
  password: boolean;
  google: boolean;
  mail: boolean;
  providerError?: boolean;
  submitAction: (state: AccountResult, form: FormData) => Promise<AccountResult>;
  googleAction: () => Promise<void>;
};

const labels: Record<AccountMode, string> = {
  login: "Sign in", signup: "Create account", "forgot-password": "Send reset link",
  "reset-password": "Save password", "verify-email": "Verify email",
};

function PasswordField({ label, name, current = false, recovery = false }: { label: string; name: string; current?: boolean; recovery?: boolean }) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="account-field">
      <div className="account-label">
        <label htmlFor={name}>{label}</label>
        {recovery && <a href="/forgot-password">Forgot password?</a>}
      </div>
      <div className="account-secret">
        <input id={name} name={name} type={visible ? "text" : "password"} required
          minLength={current ? undefined : 12} maxLength={256}
          autoComplete={current ? "current-password" : "new-password"}
          aria-describedby={!current && name === "password" ? "password-help" : undefined} />
        <button type="button" onClick={() => setVisible(!visible)}
          aria-label={`${visible ? "Hide" : "Show"} ${label.toLowerCase()}`}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round">
            <path d="M2 12Q12 -2 22 12Q12 26 2 12Z" /><circle cx="12" cy="12" r="3" />
            {visible && <path d="M4 4l16 16" />}
          </svg>
        </button>
      </div>
      {!current && name === "password" && <p id="password-help" className="account-hint">Use 12 to 128 characters.</p>}
    </div>
  );
}

function Confirmation({ mode }: { mode: AccountMode }) {
  const reset = mode === "forgot-password";
  const sent = reset || mode === "signup";
  return (
    <div role="status">
      <h1>{sent ? "Check your email" : mode === "verify-email" ? "Email verified" : "Password updated"}</h1>
      {sent ? <>
        <p>{reset
          ? "If there’s a password account for this address, we’ve sent a link to reset it."
          : "If you’re new to Hunt, we’ve sent a link to verify your email. Already registered? Sign in or reset your password."}</p>
        <p className="account-note">Check your spam folder if you don’t see it. The link expires in 30 minutes.</p>
        <a className="account-button secondary" href={reset ? "/forgot-password" : "/signup"}>Try another email</a>
        <a className="account-back" href="/login">Back to sign in</a>
      </> : <>
        <p>{mode === "verify-email" ? "Your account is ready. Sign in to start your research." : "Your old password no longer works. Sign in again with your new password."}</p>
        <a className="account-button" href="/login">Go to sign in</a>
      </>}
    </div>
  );
}

function LinkError({ mode }: { mode: AccountMode }) {
  return <>
    <h1>This link is unavailable</h1>
    <p>The link may be incomplete, expired or already used. Request another email to continue.</p>
    <a className="account-button" href={mode === "verify-email" ? "/signup" : "/forgot-password"}>Request a new link</a>
    <a className="account-back" href="/login">Back to sign in</a>
  </>;
}

function GoogleButton({ action }: { action: () => Promise<void> }) {
  return <>
    <div className="account-divider">or</div>
    <form action={action}>
      <button className="account-button secondary" type="submit">
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" strokeWidth="4">
          <path stroke="#4285f4" d="M12 12h9q0 4-3 7" />
          <path stroke="#34a853" d="M18 19A9 9 0 0 1 4 16"/>
          <path stroke="#fbbc05" d="M4 16a9 9 0 0 1 0-8"/>
          <path stroke="#ea4335" d="M4 8a9 9 0 0 1 14-3"/>
        </svg>
        Continue with Google
      </button>
    </form>
  </>;
}

export function AccountForm({ mode, password, google, mail, providerError, submitAction, googleAction }: Props) {
  const login = mode === "login";
  const signup = mode === "signup";
  const recovery = mode === "forgot-password";
  const reset = mode === "reset-password";
  const verify = mode === "verify-email";
  const needsLink = reset || verify;
  const canSubmit = password && (!(recovery || signup) || mail);
  const [state, send, pending] = useActionState(submitAction, {});
  const [token, setToken] = useState<string | null>(null);
  const consumed = useRef(false);
  const [email, setEmail] = useState("");
  const [mismatch, setMismatch] = useState(false);

  useEffect(() => {
    if (!needsLink || consumed.current) return;
    consumed.current = true;
    const value = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
    setToken(/^[a-zA-Z0-9_-]{32,128}$/.test(value) ? value : "");
    if (window.location.hash) window.history.replaceState(window.history.state, "", window.location.pathname);
  }, [needsLink]);

  return <main className="account-page">
    <div className="account-box">
      <a className="account-brand" href="/" aria-label="Hunt home"><HuntBrand /></a>
      {state.success ? <Confirmation mode={mode} /> : needsLink && token === null ?
        <p role="status">Opening your link…</p> : (needsLink && !token) || state.invalidLink ?
          <LinkError mode={mode} /> : <>
            <h1>{accountTitles[mode]}</h1>
            {recovery && <p>Enter your account email and we’ll send you a link to choose a new password.</p>}
            {reset && <p>You’ll use this password the next time you sign in to Hunt.</p>}
            {verify && <p>Enter the password you chose when signing up. Only continue if you requested this account.</p>}
            {providerError && <p role="alert">Sign-in didn’t finish. Try again or use a different sign-in method.</p>}
            {!canSubmit && <p className="account-note" role="status">{password
              ? "Email delivery isn’t set up yet. Please try again later."
              : google ? "Email sign-in isn’t set up yet. You can continue with Google." : "Account sign-in isn’t set up on this deployment yet."}</p>}
            <form action={send} onChange={() => setMismatch(false)} onSubmit={event => {
              if (!reset) return;
              const values = new FormData(event.currentTarget);
              if (values.get("password") !== values.get("confirm")) {
                event.preventDefault();
                setMismatch(true);
                event.currentTarget.querySelector<HTMLInputElement>("#confirm")?.focus();
              }
            }}>
              <fieldset disabled={!canSubmit || pending}>
                {needsLink && <input type="hidden" name="token" value={token ?? ""} />}
                {!needsLink && <div className="account-field">
                  <label htmlFor="email">Email address</label>
                  <input type="email" id="email" name="email" required maxLength={254} autoComplete="email"
                    placeholder="you@example.com" autoCapitalize="none" spellCheck={false}
                    value={email} onChange={event => setEmail(event.target.value)} />
                </div>}
                {(login || signup || reset || verify) && <PasswordField name="password" label={reset ? "New password" : "Password"} current={login || verify} recovery={login} />}
                {reset && <PasswordField name="confirm" label="Confirm new password" />}
                {(mismatch || state.error) && <p role="alert">{mismatch ? "The passwords do not match." : state.error}</p>}
                <button className="account-button" type="submit" aria-busy={pending}>
                  {pending ? "Please wait…" : labels[mode]}
                  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 12h16m-6-6 6 6-6 6" /></svg>
                </button>
              </fieldset>
            </form>
            {(login || signup) && google && <GoogleButton action={googleAction} />}
            {login && <p className="account-switch">New to Hunt? <a href="/signup">Create an account</a></p>}
            {signup && <>
              <p className="account-switch">Already registered? <a href="/login">Sign in</a></p>
              {google && <p className="account-note">Already use Google? Continue with Google to keep your searches. Email signup creates a separate account.</p>}
            </>}
            {(recovery || verify || reset) && <a href="/login" className="account-back">← &nbsp; Back to sign in</a>}
            {recovery && google && <p className="account-note"><strong>Signed up with Google?</strong>Use Google to sign in. You can manage your password in your Google account.</p>}
          </>}
      {(login || signup) && !state.success && <a className="account-preview" href="/demo">Explore with sample listings →</a>}
    </div>
  </main>;
}
