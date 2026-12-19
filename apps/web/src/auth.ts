import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import { createHash } from "node:crypto";
import { authenticatePassword, passwordConfigured, passwordSessionValid } from "./lib/password-accounts";

declare module "next-auth" {
  interface Session {
    huntAccountId: string;
    huntProvider: "google" | "credentials";
  }
  interface User {
    credentialVersion?: number;
  }
}

export function googleConfigured() {
  const mode = process.env.HUNT_AUTH_MODE;
  return (mode === "google" || mode === "accounts") && process.env.HUNT_DEMO_MODE !== "true" &&
    Boolean(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET &&
    (process.env.AUTH_SECRET?.length ?? 0) >= 32);
}

export const { auth, handlers, signIn, signOut } = NextAuth({
  providers: [
    ...(googleConfigured() ? [Google] : []),
    ...(passwordConfigured() ? [Credentials({
      credentials: { email: { type: "email" }, password: { type: "password" } },
      authorize: ({ email, password }) => authenticatePassword(email, password),
    })] : []),
  ],
  pages: { signIn: "/login" },
  session: { strategy: "jwt" },
  callbacks: {
    async jwt({ token, account, user }) {
      if (account?.provider === "google" && account.providerAccountId) {
        token.huntProvider = "google";
        token.huntAccountId = createHash("sha256")
          .update("https://accounts.google.com:" + account.providerAccountId)
          .digest("hex");
      } else if (account?.provider === "credentials") {
        token.huntProvider = "credentials";
        token.huntAccountId = user.id;
        token.credentialVersion = user.credentialVersion;
      }
      if (typeof token.huntAccountId !== "string" || !/^[a-f0-9]{64}$/.test(token.huntAccountId)) return null;
      // Older Google-only JWTs carry the owner hash without a provider label.
      if (!account && token.huntProvider === undefined) token.huntProvider = "google";
      if (token.huntProvider === "credentials") {
        if (typeof token.credentialVersion !== "number" ||
            !await passwordSessionValid(token.huntAccountId, token.credentialVersion)) return null;
      } else if (token.huntProvider !== "google" || !googleConfigured()) {
        return null;
      }
      return token;
    },
    session({ session, token }) {
      return {
        ...session,
        huntAccountId: token.huntAccountId as string,
        huntProvider: token.huntProvider as "google" | "credentials",
      };
    },
  },
});
