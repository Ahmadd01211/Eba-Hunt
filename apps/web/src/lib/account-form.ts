export type AccountMode = "login" | "signup" | "forgot-password" | "reset-password" | "verify-email";
export type AccountResult = { error?: string; invalidLink?: boolean; success?: boolean };

export const accountTitles: Record<AccountMode, string> = {
  login: "Sign in to Hunt",
  signup: "Create an account",
  "forgot-password": "Reset your password",
  "verify-email": "Verify your email",
  "reset-password": "Set a new password",
};
