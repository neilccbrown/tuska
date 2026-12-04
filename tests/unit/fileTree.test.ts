import { describe, expect, it } from 'vitest'
import { ancestors, likelyBinary, matchFileNames, treeRows } from '../../src/model/fileTree'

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

describe('matchFileNames', () => {
  const files = ['src/App.vue', 'src/app.test.ts', 'docs/a.b.md', 'README.md']
  it('matches the text literally, ignoring case by default', () => {
    expect(matchFileNames(files, 'app', false)).toEqual(['src/App.vue', 'src/app.test.ts'])
    expect(matchFileNames(files, 'app', true)).toEqual(['src/app.test.ts'])
  })
  it('does not treat the query as a pattern', () => {
    expect(matchFileNames(files, 'a.b', false)).toEqual(['docs/a.b.md'])
    expect(matchFileNames(files, '.*', false)).toEqual([])
  })
  it('matches directory names too, and nothing for an empty query', () => {
    expect(matchFileNames(files, 'docs/', false)).toEqual(['docs/a.b.md'])
    expect(matchFileNames(files, '', false)).toEqual([])
  })
})

describe('ancestors', () => {
  it('lists the enclosing folders, outermost first', () => {
    expect(ancestors('a/b/c.txt')).toEqual(['a', 'a/b'])
    expect(ancestors('top.txt')).toEqual([])
  })
})

describe('likelyBinary', () => {
  it('recognises non-text files by extension, ignoring case', () => {
    for (const n of ['logo.png', 'PHOTO.JPG', 'a.tar.gz', 'lib.so', 'font.woff2', 'x.pdf']) expect(likelyBinary(n), n).toBe(true)
  })
  it('treats source, config and unknown files as text', () => {
    for (const n of ['README.md', 'main.py', 'icon.svg', 'Makefile', 'package-lock.json', '.png', 'notes']) expect(likelyBinary(n), n).toBe(false)
  })
})
