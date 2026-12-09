import "server-only";

import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";

export async function offerBrowserId() {
  const store = await cookies();
  const existing = store.get("hunt-offer-browser")?.value;
  if (existing && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(existing)) return existing;
  const id = randomUUID();
  store.set("hunt-offer-browser", id, {
    httpOnly: true, sameSite: "strict", path: "/", maxAge: 60 * 60 * 24 * 30,
    secure: process.env.HUNT_SECURE_COOKIES === "true",
  });
  return id;
}
