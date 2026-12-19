import { accountTitles } from "@/lib/account-form";
import { AccountScreen } from "../AccountScreen";

export const metadata = {
  title: accountTitles["forgot-password"] + " · Hunt",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function Page() {
  return <AccountScreen mode="forgot-password" />;
}
