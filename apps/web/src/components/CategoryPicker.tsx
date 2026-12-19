"use client";
import { useMemo, useState } from "react";
import { Icon } from "./WorkspaceIcon";
import type { CategoryNode } from "@/lib/api-types";

type Props = { allowParent?: boolean; nodes: CategoryNode[]; value: string; onChange: (id: string, name?: string) => void; unavailable?: boolean; invalid?: boolean };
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
export function CategoryPicker({ nodes, value, onChange, allowParent = false, unavailable, invalid }: Props) {
  const [searching, setSearching] = useState(false);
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
    if (selected && (allowParent || selected.leafCategoryTreeNode)) {
      onChange(id, selected.category.categoryName);
      setSearching(false);
      setQuery("");
    } else onChange("");
  }
  return <div className="category-picker">
    <button type="button" aria-label="Find a category" aria-expanded={searching} className="find-category" onClick={() => setSearching(!searching)}><Icon name="search" /> Find</button>
    {searching && <label>Search categories<input autoFocus value={query} onChange={event => setQuery(event.target.value)} placeholder="e.g. trading cards" /></label>}
    {searching && query.trim() && <label>Matching categories<select aria-label="Matching categories" value="" onChange={event => {choose(event.target.value); setQuery("");}}><option value="">{results.length ? "Choose a matching category" : "No matching categories"}</option>{results.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select><span className="field-note">Showing up to 100 matches. Refine your search for more specific results.</span></label>}
    {levels.map((siblings, index) => <label key={index}>{index ? `Subcategory ${index}` : "Category"}<select aria-label={index ? `Subcategory ${index}` : "Category"} value={path[index]?.category.categoryId ?? ""} onChange={event => choose(event.target.value)} aria-invalid={invalid || undefined} aria-describedby={invalid ? "filter-error" : undefined} required={!allowParent || index === 0} disabled={!siblings.length}><option value="">{siblings.length ? "Choose a category" : unavailable ? "Categories unavailable" : "Loading categories…"}</option>{[...siblings].sort((a,b)=>a.category.categoryName.localeCompare(b.category.categoryName)).map(node => <option key={node.category.categoryId} value={node.category.categoryId}>{node.category.categoryName}</option>)}</select></label>)}
    {path.length > 0 && !value && <p className="field-note">Choose a final subcategory to search.</p>}
  </div>;
}
