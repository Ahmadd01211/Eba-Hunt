const origin = "https://api.ebay.com";
const taxonomy = "/commerce/taxonomy/v1";

export class EbayError extends Error {
  constructor(readonly status: number, detail: string) {
    super(detail);
  }
}

export function createEbayClient(clientId: string, secret: string, transport = fetch) {
  let token: { value: string; expires: number } | undefined;
  let pending: Promise<string> | undefined;

  async function request(path: string, reserve: () => Promise<void>, init: RequestInit) {
    await reserve();
    const response = await transport(origin + path, {
      ...init,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 429) throw new EbayError(429, "eBay request allowance reached.");
    if (!response.ok) throw new EbayError(503, "category_provider_unavailable");
    return response.json();
  }

  async function getToken(reserve: () => Promise<void>) {
    if (token && token.expires > Date.now()) return token.value;
    if (pending) return pending;
    pending = (async () => {
      const response = await request("/identity/v1/oauth2/token", reserve, {
        method: "POST",
        headers: {
          Authorization: "Basic " + Buffer.from(clientId + ":" + secret).toString("base64"),
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          scope: "https://api.ebay.com/oauth/api_scope",
        }),
      });
      if (typeof response?.access_token !== "string" || !response.access_token ||
          !Number.isFinite(response.expires_in) || response.expires_in <= 0) {
        throw new EbayError(503, "category_provider_unavailable");
      }
      token = { value: response.access_token, expires: Date.now() + (response.expires_in - 60) * 1000 };
      return token.value;
    })();
    try {
      return await pending;
    } finally {
      pending = undefined;
    }
  }

  return {
    async categories(marketplace: string, reserve: () => Promise<void>) {
      const init = { headers: { Authorization: "Bearer " + await getToken(reserve) } };
      const tree = await request(
        taxonomy + "/get_default_category_tree_id?marketplace_id=" + encodeURIComponent(marketplace),
        reserve, init,
      );
      if (typeof tree?.categoryTreeId !== "string" || !/^\d+$/.test(tree.categoryTreeId)) {
        throw new EbayError(502, "category_tree_invalid");
      }
      const result = await request(taxonomy + "/category_tree/" + tree.categoryTreeId, reserve, init);
      const children: unknown = result?.rootCategoryNode?.childCategoryTreeNodes;
      if (!Array.isArray(children)) throw new EbayError(502, "category_tree_invalid");
      return children.filter((node) => node && typeof node === "object" && !Array.isArray(node));
    },
  };
}
