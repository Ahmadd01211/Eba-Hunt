import { accountTitles } from "@/lib/account-form";
import { AccountScreen } from "../AccountScreen";

export const metadata = {
  title: accountTitles["login"] + " · Hunt",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const params = await searchParams;
  return <AccountScreen mode="login" providerError={Boolean(params.error)} />;
}
