import { describe, expect, it } from 'vitest'
import { treeRows } from '../../src/model/fileTree'

const paths = ['README.md', 'src/b.ts', 'src/a.ts', 'src/ui/x.vue', 'docs/guide.md', 'a.txt']

describe('treeRows', () => {
  it('shows only top level entries while everything is collapsed, folders first, sorted ignoring case', () => {
    expect(treeRows(paths, new Set()).map((r) => r.path)).toEqual(['docs', 'src', 'a.txt', 'README.md'])
  })

  it('lists the contents of open folders, indented, folders before files', () => {
    const rows = treeRows(paths, new Set(['src', 'src/ui']))
    expect(rows.map((r) => `${r.depth}:${r.name}${r.dir ? '/' : ''}`)).toEqual([
      '0:docs/', '0:src/', '1:ui/', '2:x.vue', '1:a.ts', '1:b.ts', '0:a.txt', '0:README.md',
    ])
  })

  it('handles an empty repository', () => {
    expect(treeRows([], new Set())).toEqual([])
  })
})
