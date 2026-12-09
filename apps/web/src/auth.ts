import NextAuth from "next-auth";
import Google from "next-auth/providers/google";
import { createHash } from "node:crypto";

export function googleConfigured() {
  return Boolean(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET &&
    (process.env.AUTH_SECRET?.length ?? 0) >= 32);
}

export const { auth, handlers, signIn, signOut } = NextAuth({
  providers: [Google],
  session: { strategy: "jwt" },
  callbacks: {
    jwt({ token, account }) {
      if (account?.provider === "google" && account.providerAccountId) {
        token.huntAccountId = createHash("sha256")
          .update("https://accounts.google.com:" + account.providerAccountId)
          .digest("hex");
      }
      return token;
    },
    session({ session, token }) {
      return { ...session, huntAccountId: token.huntAccountId };
    },
  },
});
