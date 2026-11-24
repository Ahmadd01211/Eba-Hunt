import type { components } from "./api-types.generated";

export type SearchRequest = components["schemas"]["SearchRequest"];
export type JobView = components["schemas"]["JobView"];
export type ListingResult = components["schemas"]["ListingResult"];
export type WindowEvidence = components["schemas"]["WindowEvidence"];

export type CategoryNode = {
  category: { categoryId: string; categoryName: string };
  childCategoryTreeNodes?: CategoryNode[];
  leafCategoryTreeNode?: boolean;
};
