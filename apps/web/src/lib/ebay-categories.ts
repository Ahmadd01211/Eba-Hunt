import "server-only";

import { currentAccount } from "./account";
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

function newRedisClient(url: string) {
  return createClient({
    url,
    disableOfflineQueue: true,
    socket: { connectTimeout: 3000, reconnectStrategy: false },
  });
}

let redisConnection: Promise<ReturnType<typeof newRedisClient>> | undefined;

export function getRedis() {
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

export function getEbayClient() {
  const id = process.env.EBAY_CLIENT_ID;
  const secret = process.env.EBAY_CLIENT_SECRET;
  if (!id || !secret) throw new EbayError(503, "category_provider_unconfigured");
  ebayClient ??= createEbayClient(id, secret);
  return ebayClient;
}

export async function reserveEbayQuota(account: string | null) {
  const prefix = "{" + (process.env.HUNT_EBAY_QUOTA_NAMESPACE ?? "hunt") + ":ebay-quota}";
  const redis = await getRedis();
  const result = await redis.eval(reserveScript, {
    keys: [prefix + ":account:" + (account ?? "local"), prefix + ":global"],
    arguments: [
      process.env.HUNT_EBAY_ACCOUNT_DAILY_LIMIT ?? "250",
      process.env.HUNT_EBAY_GLOBAL_DAILY_LIMIT ?? "4000",
    ],
  });
  if (result === 1) throw new EbayError(429, "ebay_account_quota_reached");
  if (result === 2) throw new EbayError(429, "ebay_global_quota_reached");
  if (result !== 0) throw new EbayError(503, "category_provider_unavailable");
}

export async function loadEbayCategories(marketplace: string, headers: Headers) {
  const account = await currentAccount(headers);
  const client = getEbayClient();
  try {
    return await client.categories(marketplace, async () => {
      try {
        await reserveEbayQuota(account);
      } catch (error) {
        if (error instanceof EbayError) throw error;
        throw new EbayError(503, "category_quota_unavailable");
      }
    });
  } catch (error) {
    if (error instanceof EbayError) throw error;
    if (error instanceof SyntaxError) throw new EbayError(502, "category_response_invalid");
    if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) {
      throw new EbayError(504, "category_provider_timeout");
    }
    throw new EbayError(503, "category_network_unavailable");
  }
}
