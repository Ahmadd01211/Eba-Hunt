// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { getRedis, reserveEbayQuota } from "./ebay-categories";

const { connect, create, evaluate } = vi.hoisted(() => ({
  connect: vi.fn(), create: vi.fn(), evaluate: vi.fn(),
}));
vi.mock("redis", () => ({ createClient: create }));
afterEach(() => vi.unstubAllEnvs());

it("uses TLS with SNI, clears rejected connections and keeps quota checks active", async () => {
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
