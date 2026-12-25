// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { getRedis, reserveEbayQuota } from "./ebay-categories";

const { connect, create, evaluate } = vi.hoisted(() => ({
  connect: vi.fn(), create: vi.fn(), evaluate: vi.fn(),
}));
vi.mock("redis", () => ({ createClient: create }));
afterEach(() => vi.unstubAllEnvs());

it("uses TLS with SNI, clears rejected connections and keeps quota checks active", async () => {
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("HUNT_REDIS_URL", ' "rediss://default:fixture@test.upstash.io:6379" ');
  create.mockReturnValue({ connect, on: vi.fn(), eval: evaluate });
  connect.mockRejectedValueOnce(new Error("WRONGPASS fixture")).mockResolvedValueOnce(undefined);
  await expect(getRedis()).rejects.toMatchObject({ message: "category_redis_auth" });
  expect(create).toHaveBeenCalledWith(expect.objectContaining({
    RESP: 2, socket: expect.objectContaining({ tls: true, servername: "test.upstash.io" }),
  }));
  evaluate.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
  await expect(reserveEbayQuota("user")).rejects.toMatchObject({ status: 429 });
  await expect(reserveEbayQuota("user")).resolves.toBeUndefined();
  expect(connect).toHaveBeenCalledTimes(2);
});

// The REST transport must use the same atomic script and never retry a write.
it("reserves via Upstash HTTPS without opening a socket or retrying a rejected command", async () => {
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://fixture.upstash.io");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test-token");
  const post = vi.fn().mockResolvedValueOnce(Response.json({ result: 0 }))
    .mockResolvedValueOnce(Response.json({ error: "unauthorized" }, { status: 401 }));
  vi.stubGlobal("fetch", post);
  try {
    await reserveEbayQuota("account");
    const [url, init] = post.mock.calls[0];
    expect(url).toBe("https://fixture.upstash.io");
    expect(init.headers.Authorization).toBe("Bearer test-token");
    expect(JSON.parse(init.body)).toEqual(["EVAL", expect.stringContaining("INCR"), 2,
      expect.stringContaining(":account:account"), expect.stringContaining(":global"), expect.any(String), expect.any(String)]);
    await expect(reserveEbayQuota("account")).rejects.toMatchObject({ message: "category_redis_auth" });
    expect(post).toHaveBeenCalledTimes(2);
  } finally { vi.unstubAllGlobals(); }
});
