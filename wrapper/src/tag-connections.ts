import type { Library } from '../../shared/types.js';

export function tagConnections(library: Library, tagId?: number | null) {
  if (tagId == null) return { parents: [], children: [] };
  const parentIds = new Set<number>();
  const childIds = new Set<number>();
  for (const edge of library.edges) {
    if (edge.childId === tagId) parentIds.add(edge.parentId);
    if (edge.parentId === tagId) childIds.add(edge.childId);
  }
  return {
    parents: library.tags.filter((tag) => parentIds.has(tag.id)),
    children: library.tags.filter((tag) => childIds.has(tag.id)),
  };
}
