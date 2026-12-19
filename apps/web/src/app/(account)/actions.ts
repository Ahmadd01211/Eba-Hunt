"use server";

import { AuthError } from "next-auth";
import { redirect } from "next/navigation";
import { googleConfigured, signIn } from "@/auth";
import type { AccountMode, AccountResult } from "@/lib/account-form";
import { demoModeEnabled } from "@/lib/demo-fixtures";
import {
  mailConfigured, passwordConfigured, PasswordAccountError, registerAccount,
  requestPasswordReset, resetPassword, verifyAccount,
} from "@/lib/password-accounts";

function field(form: FormData, name: string) {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

export async function submitAccount(mode: AccountMode, _previous: AccountResult, form: FormData): Promise<AccountResult> {
  const unavailable = { error: "We couldn’t complete that request. Please try again later." };
  if (demoModeEnabled() || !passwordConfigured()) return unavailable;
  const email = field(form, "email").trim();
  const password = field(form, "password");
  const token = field(form, "token");
  if (mode === "login") {
    if (!email || !password || password.length > 256 || email.length > 254) {
      return { error: "Enter a valid email address and password." };
    }
    try {
      await signIn("credentials", { email, password, redirectTo: "/", redirect: false });
    } catch (error) {
      if (error instanceof AuthError && error.type === "CredentialsSignin") {
        return { error: "Email or password is incorrect. Check your details and make sure your email is verified." };
      }
      return unavailable;
    }
    redirect("/");
  }
  try {
    if (mode === "signup" || mode === "forgot-password") {
      if (!mailConfigured()) return unavailable;
      if (mode === "signup") await registerAccount(email, password);
      else await requestPasswordReset(email);
    } else if (mode === "verify-email") {
      await verifyAccount(token, password);
    } else if (mode === "reset-password") {
      if (password !== field(form, "confirm")) return { error: "The passwords do not match." };
      await resetPassword(token, password);
    } else {
      return unavailable;
    }
    return { success: true };
  } catch (error) {
    if (error instanceof PasswordAccountError) {
      return error.code === "token" ? { invalidLink: true } : { error: error.message };
    }
    return unavailable;
  }
}

export async function continueWithGoogle() {
  if (demoModeEnabled() || !googleConfigured() || !["accounts", "google"].includes(process.env.HUNT_AUTH_MODE ?? "")) {
    redirect("/login?error=unavailable");
  }
  try {
    await signIn("google", { redirectTo: "/" });
  } catch (error) {
    if (error instanceof AuthError) redirect("/login?error=provider");
    throw error;
  }
}
