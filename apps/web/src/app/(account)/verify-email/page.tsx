import { accountTitles } from "@/lib/account-form";
import { AccountScreen } from "../AccountScreen";

export const metadata = {
  title: accountTitles["verify-email"] + " · Hunt",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function Page() {
  return <AccountScreen mode="verify-email" />;
}
