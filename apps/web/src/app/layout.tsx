import type { Metadata } from "next";
import { connection } from "next/server";
import "./globals.css";

export const metadata: Metadata = {
  title: "Hunt — Product research",
  description: "Search products and review sales history with clear evidence coverage.",
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  await connection();
  const demoMode = process.env.HUNT_DEMO_MODE === "true";
  return <html lang="en"><body>{demoMode && <div className="demo-banner">DEMO MODE · Sample records only · No live eBay requests</div>}{children}</body></html>;
}
