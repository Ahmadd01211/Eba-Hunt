import { expect, test, vi } from "vitest";

import { createEbayClient } from "./ebay-client";

test("reserves quota before OAuth and each taxonomy request, and reuses the token", async () => {
  const reserve = vi.fn(async () => {});
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "token", expires_in: 7200 }))
    .mockResolvedValueOnce(Response.json({ categoryTreeId: "0" }))
    .mockResolvedValueOnce(Response.json({ rootCategoryNode: { childCategoryTreeNodes: [] } }))
    .mockResolvedValueOnce(Response.json({ categoryTreeId: "0" }))
    .mockResolvedValueOnce(Response.json({ rootCategoryNode: { childCategoryTreeNodes: [] } }));
  const client = createEbayClient("id", "secret", transport);

  await expect(client.categories("EBAY_US", reserve)).resolves.toEqual([]);
  await expect(client.categories("EBAY_US", reserve)).resolves.toEqual([]);
  expect(reserve).toHaveBeenCalledTimes(5);
  expect(reserve.mock.invocationCallOrder[0]).toBeLessThan(transport.mock.invocationCallOrder[0]);
  expect(transport.mock.calls[1]?.[0]).toContain("marketplace_id=EBAY_US");
});

test("does not contact eBay if quota reservation fails", async () => {
  const transport = vi.fn<typeof fetch>();
  const client = createEbayClient("id", "secret", transport);
  const reserve = vi.fn().mockRejectedValue(new Error("quota exhausted"));

  await expect(client.categories("EBAY_US", reserve)).rejects.toThrow("quota exhausted");
  expect(transport).not.toHaveBeenCalled();
});

test("applies delivery and price filters, and shares OAuth with catalog offer lookups", async () => {
  const reserve = vi.fn(async () => {});
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "token", expires_in: 7200 }))
    .mockResolvedValueOnce(Response.json({ total: 0 }))
    .mockResolvedValueOnce(Response.json({ total: 0 }));
  const client = createEbayClient("id", "secret", transport);
  const market = { marketplace: "EBAY_CA", destinationZip: "M5V 3L9" };
  await client.searchCategory(market, {
    categoryId: "200", limit: 50, offset: 50, minPrice: "12.50", maxPrice: null,
    currency: "CAD", condition: "used", excludeSellers: ["seller-a"],
  }, reserve);
  await client.searchProductOffers(market, "epid:123456", 0, reserve);
  const [url, init] = transport.mock.calls[1]!;
  expect(new URL(String(url)).searchParams.get("filter")).toBe(
    "deliveryCountry:CA,deliveryPostalCode:M5V 3L9,price:[12.50],priceCurrency:CAD,conditions:{USED},excludeSellers:{seller-a}",
  );
  expect(new Headers(init?.headers).get("x-ebay-c-enduserctx")).toBe("contextualLocation=country%3DCA%2Czip%3DM5V%203L9");
  expect(new URL(String(transport.mock.calls[2]![0])).searchParams.get("epid")).toBe("123456");
  expect(reserve).toHaveBeenCalledTimes(3);
});

test("rejects oversized or injected Browse options before consuming quota", async () => {
  const transport = vi.fn<typeof fetch>();
  const reserve = vi.fn(async () => {});
  const client = createEbayClient("id", "secret", transport);
  const market = { marketplace: "EBAY_US", destinationZip: "10001" };
  await expect(client.searchProductOffers(market, "epid:123&limit=200", 0, reserve)).rejects.toThrow();
  await expect(client.searchProductOffers(market, "epid:123", 10000, reserve)).rejects.toThrow();
  expect(reserve).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

test("reuses compact public taxonomy by marketplace without caching quota errors", async () => {
  const leaf = { category: { categoryId: "1", categoryName: "Books" }, leafCategoryTreeNode: true };
  const transport = vi.fn<typeof fetch>(async url => {
    if (String(url).includes("oauth2")) return Response.json({ access_token: "token", expires_in: 7200 });
    if (String(url).includes("get_default")) return Response.json({ categoryTreeId: "0" });
    return Response.json({ rootCategoryNode: { childCategoryTreeNodes: [{ ...leaf, categoryTreeNodeLevel: 1 }] } });
  });
  const client = createEbayClient("id", "secret", transport);
  const reserve = vi.fn(async () => {});
  await expect(client.categories("EBAY_US", reserve)).resolves.toEqual([leaf]);
  await client.categories("EBAY_US", reserve);
  expect(transport).toHaveBeenCalledTimes(3);
  await client.categories("EBAY_GB", reserve);
  expect(transport).toHaveBeenCalledTimes(5);
});
