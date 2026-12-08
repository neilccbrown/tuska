/**
 * The environment handed to the programs the app starts.
 *
 * Those programs run a project's code (install scripts, dev servers, whatever the agent runs), so they must not simply
 * inherit everything the app was launched with: tokens and keys sitting in the launching shell (GITHUB_TOKEN, NPM_TOKEN,
 * cloud credentials, ...) would be readable by any script in any repository added. Instead each child gets an allow-list:
 *
 *   base   what ordinary tools need to work (PATH, HOME, locale, temp dir, proxy and certificate settings, version
 *          managers). Used for dependency installs and dev servers, which run the project's own scripts.
 *   git    base + what git needs to reach a remote over ssh (the agent socket, ssh/git command overrides).
 *   agent  git + what Claude Code needs to sign in and run (ANTHROPIC_*, CLAUDE_*, Bedrock/Vertex settings) and what the
 *          agent needs to use `gh` (GH_*, GITHUB_TOKEN). The agent is the one program the user directly supervises.
 *   codex  git + what OpenAI Codex needs to sign in (OPENAI_*, CODEX_*), and none of the other agents' credentials.
 *   pi     git + pi's own settings (PI_*) and the model providers' API keys, but no Anthropic subscription token.
 *   copilot  git + what GitHub Copilot needs to sign in (COPILOT_*, GH_*, GITHUB_TOKEN), and none of Claude's or the clouds' credentials.
 *
 * Anything else a project genuinely needs can be named in TUSKA_ENV_PASSTHROUGH, a comma-separated list of variable
 * names (`NPM_TOKEN`) or prefixes ending in `*` (`MYCORP_*`). That is an explicit choice by the user, so it is applied
 * to every profile.
 */
export type EnvProfile = 'base' | 'git' | 'agent' | 'copilot' | 'codex' | 'pi'

const BASE_EXACT = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LANGUAGE', 'TERM', 'COLORTERM', 'TZ', 'TMPDIR', 'TMP', 'TEMP',
  '__CF_USER_TEXT_ENCODING', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY',
  'NODE_OPTIONS', 'NODE_PATH', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'JAVA_HOME', 'GOPATH', 'GOROOT', 'CARGO_HOME', 'RUSTUP_HOME', 'VIRTUAL_ENV', 'COREPACK_HOME',
  // Windows
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'USERNAME', 'USERDOMAIN',
  'HOMEDRIVE', 'HOMEPATH', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'COMMONPROGRAMFILES', 'ALLUSERSPROFILE',
  'PUBLIC', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'COMPUTERNAME',
]
/** Version managers and tool settings that come in families. Names that look like secrets are never taken by prefix. */
const BASE_PREFIX = ['LC_', 'XDG_', 'NPM_CONFIG_', 'NVM_', 'VOLTA_', 'FNM_', 'ASDF_', 'PNPM_', 'PYENV_', 'CONDA_', 'SDKMAN_', 'HOMEBREW_']

const GIT_EXACT = ['SSH_AUTH_SOCK', 'SSH_ASKPASS', 'SSH_ASKPASS_REQUIRE', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_ASKPASS', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM']

const AGENT_EXACT = [
  // Claude Code settings that are not CLAUDE_-prefixed
  'API_TIMEOUT_MS', 'BASH_DEFAULT_TIMEOUT_MS', 'BASH_MAX_TIMEOUT_MS', 'BASH_MAX_OUTPUT_LENGTH', 'MAX_THINKING_TOKENS', 'MAX_MCP_OUTPUT_TOKENS',
  'MCP_TIMEOUT', 'MCP_TOOL_TIMEOUT', 'DISABLE_TELEMETRY', 'DISABLE_AUTOUPDATER', 'DISABLE_ERROR_REPORTING', 'DISABLE_COST_WARNINGS',
  'DISABLE_NON_ESSENTIAL_MODEL_CALLS', 'DISABLE_PROMPT_CACHING', 'USE_BUILTIN_RIPGREP',
  // Vertex AI
  'CLOUD_ML_REGION', 'GOOGLE_APPLICATION_CREDENTIALS',
  // The GitHub CLI and API
  'GITHUB_TOKEN', 'GITHUB_ENTERPRISE_TOKEN',
]
/** Providers the agent may be signed in through. These are the agent's own credentials, so they are the secrets it needs. */
const AGENT_PREFIX = ['ANTHROPIC_', 'CLAUDE_', 'AWS_', 'GOOGLE_CLOUD_', 'VERTEX_', 'GH_']

/** Prefix matches are broad, so anything that looks like a credential is skipped unless it was named exactly. */
const SECRETISH = /TOKEN|SECRET|PASSW|CREDENTIAL|API_?KEY|AUTH|PRIVATE/i

const CODEX_PREFIX = ['OPENAI_', 'CODEX_']
const COPILOT_EXACT = ['GITHUB_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']
const COPILOT_PREFIX = ['COPILOT_', 'GH_']

/** The API keys of the providers pi can use. ANTHROPIC_OAUTH_TOKEN is left out on purpose: Anthropic does not allow a Claude subscription to be used from other agents. */
const PI_EXACT = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'AZURE_OPENAI_API_KEY', 'AZURE_OPENAI_BASE_URL',
  'AZURE_OPENAI_RESOURCE_NAME', 'AZURE_OPENAI_API_VERSION', 'AZURE_OPENAI_DEPLOYMENT_NAME_MAP', 'GEMINI_API_KEY', 'GROQ_API_KEY', 'CEREBRAS_API_KEY',
  'DEEPSEEK_API_KEY', 'MISTRAL_API_KEY', 'XAI_API_KEY', 'OPENROUTER_API_KEY', 'AI_GATEWAY_API_KEY', 'FIREWORKS_API_KEY', 'TOGETHER_API_KEY',
  'AWS_PROFILE', 'AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_BEARER_TOKEN_BEDROCK',
]

const lists: Record<EnvProfile, { exact: string[]; prefix: string[] }> = {
  base: { exact: BASE_EXACT, prefix: BASE_PREFIX },
  git: { exact: [...BASE_EXACT, ...GIT_EXACT], prefix: BASE_PREFIX },
  agent: { exact: [...BASE_EXACT, ...GIT_EXACT, ...AGENT_EXACT], prefix: [...BASE_PREFIX, ...AGENT_PREFIX] },
  copilot: { exact: [...BASE_EXACT, ...GIT_EXACT, ...COPILOT_EXACT], prefix: [...BASE_PREFIX, ...COPILOT_PREFIX] },
  codex: { exact: [...BASE_EXACT, ...GIT_EXACT], prefix: [...BASE_PREFIX, ...CODEX_PREFIX] },
  pi: { exact: [...BASE_EXACT, ...GIT_EXACT, ...PI_EXACT], prefix: [...BASE_PREFIX, 'PI_'] },
}
// The agent prefixes ARE credentials (ANTHROPIC_API_KEY, AWS_SECRET_ACCESS_KEY), so they are exempt from the SECRETISH skip.
const EXEMPT_PREFIX = new Set([...AGENT_PREFIX, ...COPILOT_PREFIX, ...CODEX_PREFIX])

/** Parses TUSKA_ENV_PASSTHROUGH into exact names and `PREFIX*` prefixes (compared case-insensitively). */
function parsePassthrough(value: string | undefined): { exact: string[]; prefix: string[] } {
  const exact: string[] = []
  const prefix: string[] = []
  for (const raw of (value ?? '').split(',')) {
    const item = raw.trim().toUpperCase()
    if (!item) continue
    if (item.endsWith('*')) { if (item.length > 1) prefix.push(item.slice(0, -1)) } else exact.push(item)
  }
  return { exact, prefix }
}

/** The environment for a child of the given profile, taken from `source` (the app's own environment by default). */
export function buildEnv(profile: EnvProfile, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const l = lists[profile]
  const pass = parsePassthrough(source.TUSKA_ENV_PASSTHROUGH)
  const exact = new Set([...l.exact, ...pass.exact].map((n) => n.toUpperCase()))
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue
    const n = name.toUpperCase()
    const byPrefix = l.prefix.find((p) => n.startsWith(p))
    const ok = exact.has(n)
      || pass.prefix.some((p) => n.startsWith(p))
      || (byPrefix !== undefined && (EXEMPT_PREFIX.has(byPrefix) || !SECRETISH.test(n)))
    if (ok) out[name] = value
  }
  return out
}
