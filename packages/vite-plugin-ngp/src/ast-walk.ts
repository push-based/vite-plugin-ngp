/** An oxc ESTree node, typed loosely: callers only read the fields they check for. */
export type Node = {type: string; start: number; end: number; [key: string]: any};

/** Calls `visit` on `node` and every node below it, parents first. */
export function walk(node: Node, visit: (node: Node) => void): void {
  visit(node);
  for (const key in node) {
    const value = node[key];
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item.type === 'string') {
          walk(item, visit);
        }
      }
    } else if (value && typeof value === 'object' && typeof value.type === 'string') {
      walk(value, visit);
    }
  }
}
