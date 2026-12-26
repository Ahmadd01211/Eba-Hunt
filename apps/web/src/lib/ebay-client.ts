import type { CategoryNode } from "./api-types";

function compactCategories(nodes: unknown[]): CategoryNode[] {
  return nodes.map(value => {
    const node = value as Partial<CategoryNode> | null;
    const category = node?.category;
    if (typeof category?.categoryId !== "string" || typeof category.categoryName !== "string") {
      throw new EbayError(502, "category_tree_invalid");
    }
    const result: CategoryNode = { category: { categoryId: category.categoryId, categoryName: category.categoryName } };
    if (node?.leafCategoryTreeNode) result.leafCategoryTreeNode = true;
    else if (Array.isArray(node?.childCategoryTreeNodes)) result.childCategoryTreeNodes = compactCategories(node.childCategoryTreeNodes);
    else throw new EbayError(502, "category_tree_invalid");
    return result;
  });
}

const origin = "https://api.ebay.com";
const taxonomy = "/commerce/taxonomy/v1";

const browse = "/buy/browse/v1";
const countries = new Map([["EBAY_US", "US"], ["EBAY_GB", "GB"], ["EBAY_CA", "CA"], ["EBAY_AU", "AU"]]);

type Market = { marketplace: string; destinationZip: string };
type CategorySearch = {
  categoryId: string;
  limit: number;
  offset: number;
  minPrice: string | null;
  maxPrice: string | null;
  currency: string;
  condition: "any" | "new" | "used";
  excludeSellers: string[];
};
// A leased worker also supplies the remaining job time after reserving quota.
type Reserve = () => Promise<number | void>;

function marketCountry(market: Market) {
  const country = countries.get(market.marketplace);
  if (!country || !/^[A-Za-z0-9](?:[A-Za-z0-9 -]{0,18}[A-Za-z0-9])?$/.test(market.destinationZip)) {
    throw new EbayError(400, "Invalid marketplace or delivery postal code.");
  }
  return country;
}

function pageOptions(limit: number, offset: number) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200 ||
      !Number.isInteger(offset) || offset < 0 || offset >= 10000 || offset % limit !== 0) {
    throw new EbayError(400, "Invalid eBay page.");
  }
  return { limit: String(limit), offset: String(offset) };
}

function deliveryFilter(market: Market) {
  return "deliveryCountry:" + marketCountry(market) + ",deliveryPostalCode:" + market.destinationZip;
}

export class EbayError extends Error {
  constructor(readonly status: number, detail: string, readonly retryable = status === 503) {
    super(detail);
  }
}

export function createEbayClient(clientId: string, secret: string, transport = fetch) {
  let token: { value: string; expires: number } | undefined;
  let pending: Promise<string> | undefined;
  const trees = new Map<string, { nodes: CategoryNode[]; expires: number }>();

  async function request(path: string, reserve: Reserve, init: RequestInit, timeout = 10_000) {
    const remaining = await reserve();
    const response = await transport(origin + path, {
      ...init,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(Math.min(timeout, remaining ?? timeout)),
    });
    if (response.status === 429) throw new EbayError(429, "eBay request allowance reached.");
    if (response.status === 404 && path.startsWith(browse + "/item/get_item_by_legacy_id?")) {
      throw new EbayError(404, "listing_unavailable");
    }
    if (!response.ok) throw new EbayError(503, "category_provider_unavailable", response.status >= 500 || response.status === 408);
    return response.json();
  }

  async function getToken(reserve: Reserve) {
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

  async function browseRequest(market: Market, path: string, reserve: Reserve) {
    const country = marketCountry(market);
    const authorization = "Bearer " + await getToken(reserve);
    const body: unknown = await request(browse + path, reserve, {
      headers: {
        Authorization: authorization,
        "X-EBAY-C-MARKETPLACE-ID": market.marketplace,
        "X-EBAY-C-ENDUSERCTX": "contextualLocation=" +
          encodeURIComponent("country=" + country + ",zip=" + market.destinationZip),
      },
    });
    if (!body || typeof body !== "object" || Array.isArray(body) || ("errors" in body && body.errors)) {
      throw new EbayError(502, "ebay_browse_invalid_response");
    }
    return body as Record<string, unknown>;
  }

  return {
    async searchCategory(market: Market, search: CategorySearch, reserve: Reserve) {
      const { categoryId, minPrice, maxPrice, currency, condition, excludeSellers } = search;
      if (!/^\d{1,16}$/.test(categoryId) ||
          [minPrice, maxPrice].some((price) => price !== null && !/^\d+(?:\.\d+)?$/.test(price)) ||
          !/^[A-Z]{3}$/.test(currency) || excludeSellers.length > 250 ||
          excludeSellers.some((seller) => !/^[^\s|{},]{1,100}$/.test(seller))) {
        throw new EbayError(400, "Invalid eBay category filters.");
      }
      const filters = [deliveryFilter(market)];
      if (minPrice !== null || maxPrice !== null) {
        const range = maxPrice === null ? minPrice : (minPrice ?? "") + ".." + maxPrice;
        filters.push("price:[" + range + "]", "priceCurrency:" + currency);
      }
      if (condition === "new") filters.push("conditionIds:{1000}");
      if (condition === "used") filters.push("conditions:{USED}");
      if (excludeSellers.length) filters.push("excludeSellers:{" + excludeSellers.join("|") + "}");
      const query = new URLSearchParams({
        category_ids: categoryId, ...pageOptions(search.limit, search.offset), filter: filters.join(","),
      });
      return browseRequest(market, "/item_summary/search?" + query, reserve);
    },

    async searchProductOffers(market: Market, product: string, offset: number, reserve: Reserve) {
      const identifier = /^(epid|gtin):(\d{1,32})$/.exec(product);
      if (!identifier) throw new EbayError(400, "Invalid eBay catalog identifier.");
      const query = new URLSearchParams({
        [identifier[1]]: identifier[2], ...pageOptions(50, offset), filter: deliveryFilter(market),
      });
      return browseRequest(market, "/item_summary/search?" + query, reserve);
    },

    async legacyDetails(market: Market, id: string, reserve: Reserve) {
      if (!/^\d{9,15}$/.test(id)) throw new EbayError(400, "Invalid eBay item ID.");
      return browseRequest(market, "/item/get_item_by_legacy_id?legacy_item_id=" + id, reserve);
    },

    async itemDetails(market: Market, itemId: string, reserve: Reserve) {
      if (!/^v1\|\d{9,15}\|\d{1,20}$/.test(itemId)) throw new EbayError(400, "Invalid eBay item ID.");
      return browseRequest(market, "/item/" + encodeURIComponent(itemId), reserve);
    },

    async leafCategories(marketplace: string, categoryId: string, reserve: Reserve) {
      if (!/^\d{1,16}$/.test(categoryId)) throw new EbayError(400, "Invalid category ID.");
      const init = { headers: { Authorization: "Bearer " + await getToken(reserve) } };
      const tree = await request(taxonomy + "/get_default_category_tree_id?marketplace_id=" +
        encodeURIComponent(marketplace), reserve, init);
      if (typeof tree?.categoryTreeId !== "string" || !/^\d+$/.test(tree.categoryTreeId)) {
        throw new EbayError(502, "category_tree_invalid");
      }
      const body = await request(taxonomy + "/category_tree/" + tree.categoryTreeId +
        "/get_category_subtree?category_id=" + categoryId, reserve, init);
      const stack: unknown[] = [body?.categorySubtreeNode];
      const seen = new Set<string>();
      const leaves: string[] = [];
      while (stack.length && seen.size < 10000 && leaves.length < 100) {
        const node = stack.pop() as { category?: { categoryId?: unknown }; leafCategoryTreeNode?: boolean; childCategoryTreeNodes?: unknown[] };
        const id = node?.category?.categoryId;
        if (typeof id !== "string" || !/^\d{1,16}$/.test(id) || seen.has(id)) continue;
        seen.add(id);
        if (node.leafCategoryTreeNode === true) leaves.push(id);
        else if (Array.isArray(node.childCategoryTreeNodes)) {
          for (let index = Math.min(node.childCategoryTreeNodes.length, 10001) - 1; index >= 0; index--) {
            stack.push(node.childCategoryTreeNodes[index]);
          }
        }
      }
      if (!leaves.length) throw new EbayError(502, "category_tree_invalid");
      return { leaves, truncated: stack.length > 0 };
    },

    async categories(marketplace: string, reserve: () => Promise<void>) {
      const cached = trees.get(marketplace);
      if (cached && cached.expires > Date.now()) return cached.nodes;
      const init = { headers: { Authorization: "Bearer " + await getToken(reserve) } };
      const tree = await request(
        taxonomy + "/get_default_category_tree_id?marketplace_id=" + encodeURIComponent(marketplace),
        reserve, init,
      );
      if (typeof tree?.categoryTreeId !== "string" || !/^\d+$/.test(tree.categoryTreeId)) {
        throw new EbayError(502, "category_tree_invalid");
      }
      const result = await request(taxonomy + "/category_tree/" + tree.categoryTreeId, reserve, {
        headers: { ...init.headers, "Accept-Encoding": "gzip" },
      }, 25_000);
      const children: unknown = result?.rootCategoryNode?.childCategoryTreeNodes;
      if (!Array.isArray(children)) throw new EbayError(502, "category_tree_invalid");
      const nodes = compactCategories(children);
      if (nodes.length && countries.has(marketplace)) {
        trees.set(marketplace, { nodes, expires: Date.now() + 3600_000 });
      }
      return nodes;
    },
  };
}
