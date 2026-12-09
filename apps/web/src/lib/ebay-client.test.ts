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
