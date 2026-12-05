import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readCommandDescriptions, readDescription } from '../../electron/commands'
import { FALLBACK_COMMANDS, commandsFromInit, matchCommands } from '../../src/model/slashCommands'

describe('commandsFromInit', () => {
  const init = {
    commands: {
      names: ['model', 'clear', 'doctor', 'remote-control', '__remote-workflow', 'my-skill', 'compact'],
      hidden: ['doctor'],
      descriptions: { 'my-skill': 'Does my thing' },
    },
  }
  it('hides commands that need the terminal or do nothing headlessly, and internal ones', () => {
    expect(commandsFromInit(init).map((c) => c.name)).toEqual(['model', 'my-skill', 'compact'])
  })
  it('describes skills from the host and built-ins from the table', () => {
    const byName = Object.fromEntries(commandsFromInit(init).map((c) => [c.name, c.description]))
    expect(byName['my-skill']).toBe('Does my thing')
    expect(byName.model).toMatch(/model/i)
  })
  it('finds a plugin skill by its short name and keeps descriptions to one short line', () => {
    const cmds = commandsFromInit({
      commands: {
        names: ['anthropic-skills:pdf', 'code-review'],
        descriptions: { pdf: `Do things with PDFs. ${'More text. '.repeat(30)}` },
      },
    })
    expect(cmds[0].description).toBe('Do things with PDFs.')
    expect(cmds[1].description).toMatch(/review/i) // a bundled skill with no file on disk
  })
  it('tolerates events without a list', () => {
    expect(commandsFromInit({})).toEqual([])
    expect(commandsFromInit(undefined)).toEqual([])
  })
})

describe('before Claude has reported a list', () => {
  it('offers the headless built-ins, so "/" works on a task that has not run yet', () => {
    const names = matchCommands(FALLBACK_COMMANDS, '/').map((c) => c.name)
    expect(names).toContain('model')
    expect(names).not.toContain('clear')
  })
})

describe('matchCommands', () => {
  const cmds = [{ name: 'model' }, { name: 'compact' }, { name: 'code-review' }, { name: 'mcp' }]
  it('offers nothing unless the draft is a lone "/word"', () => {
    expect(matchCommands(cmds, 'hello')).toEqual([])
    expect(matchCommands(cmds, 'say /mo')).toEqual([])
    expect(matchCommands(cmds, '/model gpt')).toEqual([])
  })
  it('lists everything for a bare "/", prefix matches before substring matches', () => {
    expect(matchCommands(cmds, '/')).toHaveLength(4)
    expect(matchCommands(cmds, '/co').map((c) => c.name)).toEqual(['compact', 'code-review'])
    expect(matchCommands(cmds, '/view').map((c) => c.name)).toEqual(['code-review'])
  })
})

describe('reading descriptions', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cmds-'))
  const write = (rel: string, text: string) => { const f = path.join(tmp, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text) }
  it('reads one-line, quoted and folded descriptions', () => {
    write('a.md', '---\nname: a\ndescription: "Quoted one"\n---\nbody')
    write('b.md', '---\ndescription: >\n  folded over\n  two lines\nother: x\n---\n')
    write('c.md', 'no frontmatter')
    expect(readDescription(path.join(tmp, 'a.md'))).toBe('Quoted one')
    expect(readDescription(path.join(tmp, 'b.md'))).toBe('folded over two lines')
    expect(readDescription(path.join(tmp, 'c.md'))).toBeUndefined()
    expect(readDescription(path.join(tmp, 'missing.md'))).toBeUndefined()
  })
  it('collects user and project skills and commands, the project winning', () => {
    const cfg = path.join(tmp, 'cfg'), cwd = path.join(tmp, 'proj')
    write('cfg/skills/s1/SKILL.md', '---\ndescription: user s1\n---\n')
    write('cfg/skills/s2/SKILL.md', '---\ndescription: user s2\n---\n')
    write('cfg/commands/deploy.md', '---\ndescription: ship it\n---\n')
    write('proj/.claude/skills/s2/SKILL.md', '---\ndescription: project s2\n---\n')
    expect(readCommandDescriptions(cwd, cfg)).toMatchObject({ s1: 'user s1', s2: 'project s2', deploy: 'ship it' })
    write('cfg/skills/synced/abc/pdf/SKILL.md', '---\ndescription: synced pdf\n---\n')
    expect(readCommandDescriptions(cwd, cfg).pdf).toBe('synced pdf')
    expect(readCommandDescriptions(path.join(tmp, 'nowhere'), path.join(tmp, 'nowhere'))).toEqual({})
  })
})
