/** One visible line of the file tree. */
export interface TreeRow {
  /** Full path from the repository root. */
  path: string
  name: string
  depth: number
  dir: boolean
}

interface Node { name: string; path: string; dirs: Map<string, Node>; files: string[] }

/**
 * Turns a flat list of file paths into the rows to show: folders first, then files, each sorted by name, with the
 * contents of any folder not in `open` left out.
 */
export function treeRows(paths: string[], open: ReadonlySet<string>): TreeRow[] {
  const root: Node = { name: '', path: '', dirs: new Map(), files: [] }
  for (const p of paths) {
    const parts = p.split('/')
    let node = root
    for (const part of parts.slice(0, -1)) {
      let next = node.dirs.get(part)
      if (!next) node.dirs.set(part, (next = { name: part, path: node.path ? `${node.path}/${part}` : part, dirs: new Map(), files: [] }))
      node = next
    }
    node.files.push(p)
  }
  const rows: TreeRow[] = []
  const byName = (a: string, b: string) => a.localeCompare(b)
  const walk = (node: Node, depth: number) => {
    for (const name of [...node.dirs.keys()].sort(byName)) {
      const d = node.dirs.get(name)!
      rows.push({ path: d.path, name, depth, dir: true })
      if (open.has(d.path)) walk(d, depth + 1)
    }
    for (const f of node.files.sort(byName)) rows.push({ path: f, name: f.slice(f.lastIndexOf('/') + 1), depth, dir: false })
  }
  walk(root, 0)
  return rows
}
