import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";
import { createClient } from "redis";
import { createEbayClient, EbayError } from "./ebay-client";

const reserveScript = `
local account = tonumber(redis.call('GET', KEYS[1]) or '0')
local shared = tonumber(redis.call('GET', KEYS[2]) or '0')
if shared >= tonumber(ARGV[2]) then return 2 end
if account >= tonumber(ARGV[1]) then return 1 end
if redis.call('INCR', KEYS[1]) == 1 then redis.call('EXPIRE', KEYS[1], 86400) end
if redis.call('INCR', KEYS[2]) == 1 then redis.call('EXPIRE', KEYS[2], 86400) end
return 0
`;

const digest = (value: string) => createHash("sha256").update(value).digest();

function accountId(headers: Headers): string {
  const mode = process.env.HUNT_AUTH_MODE ?? "local";
  if (mode === "local" && process.env.VERCEL !== "1") return "local";
  const expected = process.env.HUNT_AUTH_GATEWAY_SECRET ?? "";
  if (mode !== "gateway" || expected.length < 32) {
    throw new EbayError(503, "Account authentication is unconfigured.");
  }
  const secret = headers.get("x-hunt-gateway-secret") ?? "";
  const subject = headers.get("x-hunt-account") ?? "";
  if (!/^[!-~]{1,255}$/.test(subject) || !timingSafeEqual(digest(secret), digest(expected))) {
    throw new EbayError(401, "Sign in to access Hunt.");
  }
  return digest(subject).toString("hex");
}

function newRedisClient(url: string) {
  return createClient({
    url,
    disableOfflineQueue: true,
    socket: { connectTimeout: 3000, reconnectStrategy: false },
  });
}

let redisConnection: Promise<ReturnType<typeof newRedisClient>> | undefined;

function getRedis() {
  if (!redisConnection) {
    const url = process.env.HUNT_REDIS_URL;
    if (!url) throw new EbayError(503, "category_provider_unconfigured");
    const client = newRedisClient(url);
    client.on("error", () => {});
    const connection = client.connect().then(() => client);
    redisConnection = connection;
    const clearConnection = () => {
      if (redisConnection === connection) redisConnection = undefined;
    };
    client.on("error", clearConnection);
    void connection.catch(clearConnection);
  }
  return redisConnection;
}

let ebayClient: ReturnType<typeof createEbayClient> | undefined;

export async function loadEbayCategories(marketplace: string, headers: Headers) {
  const account = accountId(headers);
  const id = process.env.EBAY_CLIENT_ID;
  const secret = process.env.EBAY_CLIENT_SECRET;
  if (!id || !secret) throw new EbayError(503, "category_provider_unconfigured");
  ebayClient ??= createEbayClient(id, secret);
  const prefix = "{" + (process.env.HUNT_EBAY_QUOTA_NAMESPACE ?? "hunt") + ":ebay-quota}";
  return ebayClient.categories(marketplace, async () => {
    const redis = await getRedis();
    const result = await redis.eval(reserveScript, {
      keys: [prefix + ":account:" + account, prefix + ":global"],
      arguments: [
        process.env.HUNT_EBAY_ACCOUNT_DAILY_LIMIT ?? "250",
        process.env.HUNT_EBAY_GLOBAL_DAILY_LIMIT ?? "4000",
      ],
    });
    if (result === 1 || result === 2) throw new EbayError(429, "eBay request allowance reached.");
    if (result !== 0) throw new EbayError(503, "category_provider_unavailable");
  });
}
