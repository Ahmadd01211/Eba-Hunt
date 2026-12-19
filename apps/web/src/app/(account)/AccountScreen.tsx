import { googleConfigured } from "@/auth";
import { AccountForm } from "@/components/AccountForm";
import type { AccountMode } from "@/lib/account-form";
import { demoModeEnabled } from "@/lib/demo-fixtures";
import { mailConfigured, passwordConfigured } from "@/lib/password-accounts";
import { continueWithGoogle, submitAccount } from "./actions";
import "./account.css";

export function AccountScreen({ mode, providerError }: { mode: AccountMode; providerError?: boolean }) {
  const enabled = !demoModeEnabled() && ["google", "accounts"].includes(process.env.HUNT_AUTH_MODE ?? "");
  return <AccountForm mode={mode} submitAction={submitAccount.bind(null, mode)}
    googleAction={continueWithGoogle} google={enabled && googleConfigured()}
    password={enabled && passwordConfigured()} mail={enabled && mailConfigured()} providerError={providerError} />;
}
