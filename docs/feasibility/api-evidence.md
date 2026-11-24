# API evidence and sources

Latest 2026-11-24 06:08 Asia/Karachi: rotated keys succeeded; all six bounded API requests returned HTTP200, four unique candidates were discovered and one enriched. See api-evidence.json and the latest section of decision.md. Earlier failure descriptions below are historical; quotas and intended-server compatibility remain unverified.

Live results are in api-evidence.json and decision.md. Both local token attempts returned HTTP401; the second safely identified invalid_client. No actual category/discovery/enrichment payload has been collected. Synthetic fixtures exercise the diagnostic implementation only; they do not establish present eBay compatibility, field availability, pagination or quota.

Official references consulted 2026-11-24:

- [Browse overview](https://developer.ebay.com/api-docs/buy/static/api-browse.html): category-based discovery and getItem enrichment overview.
- [Browse search reference](https://developer.ebay.com/develop/api/buy/browse_api/item_summary/search): application token and search resource. Documentation extraction returned the overview rather than complete method parameter details; exact method limits remain subject to live validation.
- [Current Browse API OpenAPI specification](https://developer.ebay.com/develop/api/spec/browse_api.json): checked 2026-11-24 for M3. It confirms one `category_ids` value per request, page `limit`/`offset` controls, and a 10,000-item maximum result set. Offset must align to the requested limit; `next` is the continuation signal, while `total` is approximate and cannot determine exhaustion. Search defaults to listings that offer `FIXED_PRICE`; the M3 result explicitly records this narrower scope. Item summaries can contain REST and legacy IDs, price, and separate shipping options; variation-level evidence is not promoted to a parent-level price.
- [Buy category taxonomy](https://developer.ebay.com/api-docs/buy/static/buy-categories.html): default marketplace tree, nested childCategoryTreeNodes and leafCategoryTreeNode structure.
- [Client credentials grant](https://developer.ebay.com/api-docs/static/oauth-client-credentials-grant.html): application-token grant and matching method scopes. Redirects to the current authorization guide.

The implemented production REST paths remain diagnostic hypotheses until requests succeed; they are not certified from fixture tests. The token endpoint did respond with invalid_client. No assumptions about public Browse data providing sold history are made. Account quotas and collection rights require their own evidence.
