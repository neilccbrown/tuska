import { describe, expect, it } from 'vitest'
import { agentEnv, projectConfigArgs, sandboxArgs } from '../../electron/agent'
import { buildEnv } from '../../electron/env'

const launching = {
  PATH: '/usr/bin', HOME: '/home/u', LANG: 'en_GB.UTF-8', LC_ALL: 'C', TMPDIR: '/tmp', XDG_CONFIG_HOME: '/home/u/.config',
  HTTPS_PROXY: 'http://proxy:3128', https_proxy: 'http://proxy:3128', NODE_OPTIONS: '--max-old-space-size=4096',
  NVM_DIR: '/home/u/.nvm', NPM_CONFIG_REGISTRY: 'https://registry.example/', npm_config_cache: '/home/u/.npm',
  SSH_AUTH_SOCK: '/tmp/agent.sock',
  ANTHROPIC_API_KEY: 'sk-ant-x', CLAUDE_CONFIG_DIR: '/home/u/.claude', AWS_SECRET_ACCESS_KEY: 'aws', GH_TOKEN: 'gh', GITHUB_TOKEN: 'ghp',
  NPM_TOKEN: 'npm', NPM_CONFIG__AUTH: 'basic', npm_config__authToken: 'tok', HOMEBREW_GITHUB_API_TOKEN: 'brew', DATABASE_URL: 'postgres://u:p@h/db',
  STRIPE_SECRET_KEY: 'sk', MYCORP_REGION: 'eu', MYCORP_TOKEN: 'mc',
}

describe('buildEnv', () => {
  it('base: ordinary tool settings only, no credentials', () => {
    const e = buildEnv('base', launching)
    expect(Object.keys(e).sort()).toEqual(['HOME', 'HTTPS_PROXY', 'LANG', 'LC_ALL', 'NODE_OPTIONS', 'NPM_CONFIG_REGISTRY', 'NVM_DIR', 'PATH', 'TMPDIR', 'XDG_CONFIG_HOME', 'https_proxy', 'npm_config_cache'])
  })
  it('base never takes secret-looking names by prefix (npm auth settings, Homebrew tokens)', () => {
    const e = buildEnv('base', launching)
    for (const k of ['NPM_TOKEN', 'NPM_CONFIG__AUTH', 'npm_config__authToken', 'HOMEBREW_GITHUB_API_TOKEN', 'SSH_AUTH_SOCK', 'ANTHROPIC_API_KEY', 'GITHUB_TOKEN']) expect(e).not.toHaveProperty(k)
  })
  it('git: adds the ssh agent', () => {
    const e = buildEnv('git', launching)
    expect(e.SSH_AUTH_SOCK).toBe('/tmp/agent.sock')
    expect(e).not.toHaveProperty('ANTHROPIC_API_KEY')
    expect(e).not.toHaveProperty('GH_TOKEN')
  })
  it('agent: adds Claude Code sign-in and the GitHub CLI token, still nothing unrelated', () => {
    const e = buildEnv('agent', launching)
    expect(e).toMatchObject({ ANTHROPIC_API_KEY: 'sk-ant-x', CLAUDE_CONFIG_DIR: '/home/u/.claude', AWS_SECRET_ACCESS_KEY: 'aws', GH_TOKEN: 'gh', GITHUB_TOKEN: 'ghp', SSH_AUTH_SOCK: '/tmp/agent.sock' })
    for (const k of ['NPM_TOKEN', 'DATABASE_URL', 'STRIPE_SECRET_KEY', 'MYCORP_REGION', 'HOMEBREW_GITHUB_API_TOKEN']) expect(e).not.toHaveProperty(k)
  })
  it('TUSKA_ENV_PASSTHROUGH adds exact names and PREFIX* patterns to every profile', () => {
    const src = { ...launching, TUSKA_ENV_PASSTHROUGH: ' NPM_TOKEN , mycorp_* ,,*' }
    for (const profile of ['base', 'git', 'agent'] as const) {
      const e = buildEnv(profile, src)
      expect(e).toMatchObject({ NPM_TOKEN: 'npm', MYCORP_REGION: 'eu', MYCORP_TOKEN: 'mc' })
      expect(e).not.toHaveProperty('DATABASE_URL') // a bare "*" matches nothing
    }
  })
  it('does not mutate the source and skips undefined values', () => {
    const src: NodeJS.ProcessEnv = { PATH: '/bin', HOME: undefined }
    expect(buildEnv('base', src)).toEqual({ PATH: '/bin' })
  })
  it('matches names case-insensitively (Windows spells them Path, SystemRoot)', () => {
    expect(buildEnv('base', { Path: 'C:\\x', SystemRoot: 'C:\\Windows', Secret: 's' })).toEqual({ Path: 'C:\\x', SystemRoot: 'C:\\Windows' })
  })
})

describe('agentEnv', () => {
  it('adds the dev-server port', () => {
    const e = agentEnv(5415, undefined, { PATH: '/bin', NPM_TOKEN: 'x' })
    expect(e).toMatchObject({ PATH: '/bin', PORT: '5415', TUSKA_PORT: '5415' })
    expect(e).not.toHaveProperty('NPM_TOKEN')
  })
  it('never sets CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, even if it was inherited: it makes Claude Code drop out of auto permission mode', () => {
    expect(agentEnv(undefined, undefined, { PATH: '/bin', CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1', CLAUDE_CONFIG_DIR: '/c' })).toEqual({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/c', TUSKA: '1' })
  })
  it('has no port variables without a dev-server port', () => {
    expect(agentEnv(undefined, undefined, { PATH: '/bin' })).toEqual({ PATH: '/bin', TUSKA: '1' })
  })
})

describe('projectConfigArgs', () => {
  it('limits Claude Code to the user’s own settings, so a cloned repository’s hooks and MCP servers do not run', () => {
    expect(projectConfigArgs({})).toEqual(['--setting-sources', 'user'])
    expect(projectConfigArgs({ TUSKA_TRUST_PROJECT_CONFIG: '0' })).toEqual(['--setting-sources', 'user'])
  })
  it('can be switched off for people who trust every repository they add', () => {
    expect(projectConfigArgs({ TUSKA_TRUST_PROJECT_CONFIG: '1' })).toEqual([])
  })
})

describe('sandboxArgs', () => {
  const settings = (env: NodeJS.ProcessEnv) => JSON.parse(sandboxArgs(env)[1]).sandbox
  it('is off unless TUSKA_SANDBOX=1', () => {
    expect(sandboxArgs({})).toEqual([])
    expect(sandboxArgs({ TUSKA_SANDBOX: '0' })).toEqual([])
    expect(sandboxArgs({ TUSKA_SANDBOX: 'true' })).toEqual([])
  })
  it('turns on Claude Code’s sandbox, failing rather than running unsandboxed, with git hosts and registries only', () => {
    const args = sandboxArgs({ TUSKA_SANDBOX: '1' })
    expect(args[0]).toBe('--settings')
    const s = settings({ TUSKA_SANDBOX: '1' })
    expect(s).toMatchObject({ enabled: true, failIfUnavailable: true, excludedCommands: ['git *', 'gh *'], network: { allowLocalBinding: true } })
    expect(s.network.allowedDomains).toEqual(expect.arrayContaining(['github.com', 'registry.npmjs.org']))
    expect(s.network.allowedDomains).not.toContain('*')
    expect(s.filesystem.denyRead).toEqual(expect.arrayContaining(['~/.ssh', '~/.aws', '~/.config/gh']))
  })
  it('adds the user’s extra domains', () => {
    expect(settings({ TUSKA_SANDBOX: '1', TUSKA_SANDBOX_DOMAINS: ' api.example.com, *.corp.test ,,' }).network.allowedDomains).toEqual(expect.arrayContaining(['api.example.com', '*.corp.test']))
  })
})

describe('the copilot profile', () => {
  const src = { PATH: '/bin', HOME: '/h', GH_TOKEN: 'g', GH_HOST: 'h', COPILOT_GITHUB_TOKEN: 'c', COPILOT_MODEL: 'm', GITHUB_TOKEN: 'x', SSH_AUTH_SOCK: '/s', ANTHROPIC_API_KEY: 'a', CLAUDE_CONFIG_DIR: '/c', AWS_ACCESS_KEY_ID: 'k', NPM_TOKEN: 'n', DATABASE_URL: 'd' }
  it('gives Copilot what it signs in with, and git’s ssh agent, but not Claude’s or the clouds’ credentials or anything else', () => {
    expect(buildEnv('copilot', src)).toEqual({ PATH: '/bin', HOME: '/h', GH_TOKEN: 'g', GH_HOST: 'h', COPILOT_GITHUB_TOKEN: 'c', COPILOT_MODEL: 'm', GITHUB_TOKEN: 'x', SSH_AUTH_SOCK: '/s' })
  })
  it('keeps Claude’s own profile unchanged', () => {
    expect(buildEnv('agent', src)).toMatchObject({ ANTHROPIC_API_KEY: 'a', CLAUDE_CONFIG_DIR: '/c', AWS_ACCESS_KEY_ID: 'k', GH_TOKEN: 'g' })
    expect(buildEnv('agent', src)).not.toHaveProperty('COPILOT_GITHUB_TOKEN')
  })
})
