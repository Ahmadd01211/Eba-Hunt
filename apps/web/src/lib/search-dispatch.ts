import "server-only";

import { getEbayClient, reserveEbayQuota } from "./ebay-categories";
import { collectHistory } from "./history-client";
import { database } from "./search-repository";
import { runBrowseSearch } from "./search-runner";

export function dispatchSearch(id: string) {
  return runBrowseSearch(database(), id, getEbayClient, reserveEbayQuota, collectHistory);
}
