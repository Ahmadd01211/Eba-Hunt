import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Hunt — Product research",
  description: "Search products and review sales history with clear evidence coverage.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
