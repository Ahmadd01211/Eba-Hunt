import "server-only";

type MailTransport = { origin: string; endpoint: string; sender?: { from: string; key: string } };

function loopback(url: URL) {
  return ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
}

export function mailTransport(): MailTransport | null {
  const { HUNT_APP_URL, VERCEL_URL, HUNT_TEST_MAIL_URL, RESEND_API_KEY, HUNT_MAIL_FROM } = process.env;
  try {
    const app = new URL(HUNT_APP_URL || ("https://" + (VERCEL_URL || "")));
    if (app.username || app.password || app.pathname !== "/" || app.search || app.hash) return null;

    if (HUNT_TEST_MAIL_URL) {
      const sink = new URL(HUNT_TEST_MAIL_URL);
      if (process.env.VERCEL || VERCEL_URL || !HUNT_APP_URL || !loopback(app) || !loopback(sink) ||
          app.protocol !== "http:" || sink.protocol !== "http:" || sink.username || sink.password ||
          sink.search || sink.hash) return null;
      return { origin: app.origin, endpoint: sink.href };
    }

    if (app.protocol !== "https:" || !RESEND_API_KEY?.trim() || !HUNT_MAIL_FROM?.trim()) return null;
    return {
      origin: app.origin, endpoint: "https://api.resend.com/emails",
      sender: { from: HUNT_MAIL_FROM, key: RESEND_API_KEY },
    };
  } catch {
    return null;
  }
}

export async function sendAccountMail(
  transport: MailTransport, email: string, path: "verify-email" | "reset-password", token: string,
) {
  const subject = path === "verify-email" ? "Verify your Hunt email" : "Reset your Hunt password";
  const link = transport.origin + "/" + path + "#token=" + token;
  const text = subject + "\n\n" + link + "\n\nThis link expires in 30 minutes. If you didn't request this, ignore this message.";
  const { sender } = transport;
  try {
    const response = await fetch(transport.endpoint, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000),
      headers: {
        "Content-Type": "application/json",
        ...(sender ? { Authorization: "Bearer " + sender.key } : {}),
      },
      body: JSON.stringify({ from: sender?.from, to: email, subject, text }),
    });
    if (response.ok) return;
  } catch {
    // Never expose the provider response, recipient, or single-use link in logs.
  }
  // A transport failure must not reveal which email addresses have accounts.
  console.error("Hunt account email delivery failed.");
}
