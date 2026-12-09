# Catalog coverage and new-product results

1. Add account-scoped historical identities to completed search responses. Compare only results available before the current search began, independent of the saved-offer freshness window. Regenerate the OpenAPI schema and web types.
2. Add New products and New offers views to the existing results table. Include matching catalog-identified results only, keep per-view CSV behavior, and expose low-confidence title matches in Possible duplicates without grouping them by title.
3. Add a date window to the existing identifier-coverage endpoint. Show per-search coverage from already returned results.
4. Verify account isolation, historical search restore, result tabs, and type generation. Run offline tests and the PostgreSQL integration suite, rebuild the loopback deployment, and run the browser suite.
