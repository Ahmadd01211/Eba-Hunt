"use client";
import { useMemo, useState } from "react";
import type { CategoryNode } from "@/lib/api-types";

type Props = { allowParent?: boolean; nodes: CategoryNode[]; value: string; onChange: (id: string) => void };
function findPath(nodes: CategoryNode[], id: string): CategoryNode[] {
  for (const node of nodes) {
    if (node.category.categoryId === id) return [node];
    const rest = findPath(node.childCategoryTreeNodes ?? [], id);
    if (rest.length) return [node, ...rest];
  }
  return [];
}
function leafPaths(nodes: CategoryNode[], prefix = ""): {id: string; name: string}[] {
  return nodes.flatMap(node => {
    const name = prefix + node.category.categoryName;
    return node.leafCategoryTreeNode ? [{id: node.category.categoryId, name}] : leafPaths(node.childCategoryTreeNodes ?? [], name + " > ");
  });
}
export function CategoryPicker({ nodes, value, onChange, allowParent = false }: Props) {
  const [branch, setBranch] = useState("");
  const [query, setQuery] = useState("");
  const path = findPath(nodes, value || branch);
  const leaves = useMemo(() => leafPaths(nodes), [nodes]);
  const results = query.trim() ? leaves.filter(item => item.name.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 100) : [];
  const levels: CategoryNode[][] = [nodes];
  for (const node of path) if (node.childCategoryTreeNodes?.length) levels.push(node.childCategoryTreeNodes);
  function choose(id: string) {
    setBranch(id);
    const selected = findPath(nodes, id).at(-1);
    onChange(selected && (allowParent || selected.leafCategoryTreeNode) ? id : "");
  }
  return <div>
    <label>Search categories<input value={query} onChange={event => setQuery(event.target.value)} placeholder="e.g. trading cards" /></label>
    {query.trim() && <label>Matching categories<select aria-label="Matching categories" value="" onChange={event => {choose(event.target.value); setQuery("");}}><option value="">{results.length ? "Choose a matching category" : "No matching categories"}</option>{results.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select><span className="field-note">Showing up to 100 matches. Refine your search for more specific results.</span></label>}
    {levels.map((siblings, index) => <label key={index}>{index ? `Subcategory ${index}` : "Category"}<select aria-label={index ? `Subcategory ${index}` : "Category"} value={path[index]?.category.categoryId ?? ""} onChange={event => choose(event.target.value)} required={!allowParent || index === 0} disabled={!siblings.length}><option value="">{siblings.length ? "Choose a category" : "Loading categories..."}</option>{[...siblings].sort((a,b)=>a.category.categoryName.localeCompare(b.category.categoryName)).map(node => <option key={node.category.categoryId} value={node.category.categoryId}>{node.category.categoryName}</option>)}</select></label>)}
    <p className="field-note">{path.length ? path.map(node => node.category.categoryName).join(" > ") : "Choose a category, then its subcategories."}{path.length > 0 && !value ? " ? Choose a final subcategory to search." : ""}</p>
  </div>;
}
