import { describe, expect, it } from 'vitest'
import { classifyCommand } from '../../src/model/commandKind'

describe('classifyCommand', () => {
  it.each([
    ['cat a.txt', 'read'], ['sed -n 1,5p f', 'read'], ['git diff HEAD', 'read'], ['head -3 x | wc -l', 'read'],
    ['grep -rn foo src', 'search'], ['ls -la', 'search'], ['cd x && rg foo', 'search'], ['git grep x', 'search'],
    ['sed -i s/a/b/ f', 'write'], ['rm -rf dist', 'write'], ['echo hi > out.txt', 'write'], ['cat a | tee b', 'write'], ['git commit -m x', 'write'],
    ['cat a 2>&1', 'read'], ['ls >/dev/null', 'search'],
    ['npm test', 'run'], ['FOO=1 node x.js', 'run'],
  ])('%s -> %s', (cmd, kind) => expect(classifyCommand(cmd)).toBe(kind))
})
