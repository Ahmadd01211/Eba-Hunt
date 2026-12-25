import "server-only";

import { currentAccount } from "./account";
import { createClient } from "redis";
import { isIP } from "node:net";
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
  const { protocol, hostname } = new URL(url);
  if (!hostname || !["redis:", "rediss:"].includes(protocol)) throw new TypeError();
  const socket = { connectTimeout: 6000, reconnectStrategy: false as const };
  return createClient({
    url,
    RESP: 2,
    maintNotifications: "disabled",
    disableOfflineQueue: true,
    socket: protocol === "rediss:" && !isIP(hostname.replace(/^\[|\]$/g, ""))
      ? { ...socket, tls: true, servername: hostname }
      : socket,
  });
}

function quotaFailure(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : "";
  if (/ENOTFOUND|EAI_AGAIN/i.test(message)) return new EbayError(503, "category_redis_dns");
  if (/ECONNREFUSED/i.test(message)) return new EbayError(503, "category_redis_refused");
  if (/timeout|ETIMEDOUT/i.test(message)) return new EbayError(503, "category_redis_timeout");
  if (/WRONGPASS|NOAUTH|invalid password|authentication failed/i.test(message)) return new EbayError(503, "category_redis_auth");
  if (/NOPERM|READONLY/i.test(message)) return new EbayError(503, "category_redis_permissions");
  if (/max requests|limit exceeded|quota exceeded|request limit/i.test(message)) return new EbayError(503, "category_redis_limit");
  if (/TLS|SSL|certificate/i.test(message)) return new EbayError(503, "category_redis_tls");
  return new EbayError(503, fallback);
}

let redisConnection: Promise<ReturnType<typeof newRedisClient>> | undefined;

function upstashRest(url: string, token: string) {
  if (!/^https:\/\/[a-z0-9-]+\.upstash\.io\/?$/i.test(url) || !token) {
    throw new EbayError(503, "category_redis_url_invalid");
  }
  async function command<T>(args: (number | string)[]): Promise<T> {
    const response = await fetch(url, {
      method: "POST", cache: "no-store", redirect: "error",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(args), signal: AbortSignal.timeout(6000),
    }).catch(() => { throw new EbayError(503, "category_redis_connection"); });
    if (response.status === 401 || response.status === 403) throw new EbayError(503, "category_redis_auth");
    if (response.status === 429) throw new EbayError(503, "category_redis_limit");
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || typeof data !== "object" || data.error || !("result" in data)) {
      throw quotaFailure(new Error(String(data?.error)), "category_redis_command");
    }
    return data.result;
  }
  return {
    get: (key: string) => command<string | null>(["GET", key]),
    mGet: (keys: string[]) => command<(string | null)[]>(["MGET", ...keys]),
    set: (key: string, value: string, opts: { NX?: boolean; EX: number }) =>
      command<string | null>(["SET", key, value, "EX", opts.EX, ...(opts.NX ? ["NX"] : [])]),
    eval: (script: string, opts: { keys: string[]; arguments: string[] }) =>
      command<unknown>(["EVAL", script, opts.keys.length, ...opts.keys, ...opts.arguments]),
  };
}

export function getRedis() {
  const endpoint = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (endpoint && token) return Promise.resolve(upstashRest(endpoint, token));
  if (!redisConnection) {
    const url = process.env.HUNT_REDIS_URL?.trim().replace(/^(['"])(.*)\1$/, "$2");
    if (!url) throw new EbayError(503, "category_provider_unconfigured");
    let client: ReturnType<typeof newRedisClient>;
    try {
      client = newRedisClient(url);
    } catch {
      throw new EbayError(503, "category_redis_url_invalid");
    }
    const connection = Promise.resolve().then(() => client.connect()).then(() => client)
      .catch(error => { throw quotaFailure(error, "category_redis_connection"); });
    redisConnection = connection;
    const clearConnection = () => {
      if (redisConnection === connection) redisConnection = undefined;
    };
    client.on("error", clearConnection);
    client.on("end", clearConnection);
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
        throw quotaFailure(error, "category_redis_command");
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
