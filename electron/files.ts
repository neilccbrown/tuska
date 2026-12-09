import fs from 'node:fs'
import path from 'node:path'
import { classifyFile, git, grepLiteral, MAX_FILE_BYTES, type ContentSearchResult, type FileRead } from './planet'
import { safeAppend, safeWrite } from './safeRm'

/**
 * Reading and editing files in a task's own checkout (its "satellite"). The shared planet is never written to; edits
 * only ever land in a checkout. Every path from the UI is checked to stay inside the checkout.
 */

/**
 * Resolves a repository-relative path to the real file inside `cwd`, or throws. Refuses absolute paths, `..`, anything
 * in `.git`, and symlinks that lead outside the checkout.
 */
export function resolveInCheckout(cwd: string, file: unknown): string {
  if (typeof file !== 'string' || !file || file.includes('\0') || path.isAbsolute(file) || file.startsWith('/')) throw new Error('Invalid file path')
  const parts = file.split(/[\\/]/)
  if (parts.includes('..') || parts[0] === '.git') throw new Error('Invalid file path')
  const root = fs.realpathSync(cwd)
  let real: string
  try {
    real = fs.realpathSync(path.join(root, file))
  } catch {
    throw new Error(`No such file: ${file}`)
  }
  if (!real.startsWith(root + path.sep)) throw new Error('That file is outside the checkout')
  if (!fs.statSync(real).isFile()) throw new Error(`Not a file: ${file}`)
  return real
}

/** Every file in the checkout that git knows about or would add (tracked, plus untracked and not ignored), sorted. */
export async function listCheckoutFiles(cwd: string): Promise<string[]> {
  const out = await git(cwd, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], 60000)
  const seen = new Set(out.split('\0').filter(Boolean))
  return [...seen].filter((f) => fs.existsSync(path.join(cwd, f))).sort() // tracked files deleted from disk are no longer files
}

/** Searches the checkout's current files (including uncommitted edits) for literal text. */
export function searchCheckoutContent(cwd: string, query: string, matchCase: boolean): Promise<ContentSearchResult> {
  return grepLiteral(cwd, query, matchCase)
}

export function readCheckoutFile(cwd: string, file: unknown): FileRead {
  const real = resolveInCheckout(cwd, file)
  const size = fs.statSync(real).size
  if (size > MAX_FILE_BYTES) return { kind: 'large', size }
  return classifyFile(fs.readFileSync(real))
}

export type WriteResult = { ok: true; version: string } | { ok: false; conflict: true }

/**
 * Saves text over an existing file in the checkout. `baseVersion` is the version the editor loaded; if the file has
 * changed on disk since (the agent may have edited it), nothing is written and a conflict is reported, unless `force`.
 */
export function writeCheckoutFile(cwd: string, file: unknown, text: unknown, baseVersion: unknown, force = false): WriteResult {
  if (typeof text !== 'string') throw new Error('Nothing to save')
  const real = resolveInCheckout(cwd, file)
  if (!force) {
    const now = classifyFile(fs.readFileSync(real))
    if (now.kind !== 'text' || now.version !== baseVersion) return { ok: false, conflict: true }
  }
  safeWrite(real, text, 'utf8') // in place, so the file keeps its permissions
  const saved = classifyFile(Buffer.from(text, 'utf8'))
  return { ok: true, version: saved.kind === 'text' ? saved.version : '' }
}

/** Where pasted or dropped files go: inside the checkout, so every coding agent can read them, but never committed. */
export const ATTACHMENT_DIR = '.tuska-attachments'
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024

/** A file name that is safe to create: no directories, no odd characters, never hidden, not empty, not too long. */
export function safeAttachmentName(name: unknown): string {
  const base = String(name ?? '').split(/[\\/]/).pop() ?? ''
  const clean = base.replace(/[^\w.\- ]+/g, '_').replace(/^\.+/, '').trim()
  const dot = clean.lastIndexOf('.')
  const ext = dot > 0 ? clean.slice(dot).slice(0, 16) : ''
  const stem = (dot > 0 ? clean.slice(0, dot) : clean).slice(0, 80)
  return `${stem || 'file'}${ext}`
}

/**
 * Saves a file attached to a chat message (base64 from the UI) in the checkout's attachment folder, which is hidden
 * from git through the checkout's private ignore file. Returns the checkout-relative path the agent is told about.
 */
export function saveAttachment(cwd: string, name: unknown, base64: unknown): { path: string; name: string; size: number } {
  if (typeof base64 !== 'string') throw new Error('Nothing to attach')
  const data = Buffer.from(base64, 'base64')
  if (data.length > MAX_ATTACHMENT_BYTES) throw new Error(`That file is too large to attach (the limit is ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB)`)
  const clean = safeAttachmentName(name)
  const dir = path.join(cwd, ATTACHMENT_DIR)
  fs.mkdirSync(dir, { recursive: true })
  const exclude = path.join(cwd, '.git', 'info', 'exclude')
  fs.mkdirSync(path.dirname(exclude), { recursive: true })
  const existing = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : ''
  if (!existing.split('\n').includes(`/${ATTACHMENT_DIR}/`)) safeAppend(exclude, `${existing && !existing.endsWith('\n') ? '\n' : ''}# added by tuska: files attached to chat messages\n/${ATTACHMENT_DIR}/\n`)
  let n = 0
  let file: string
  do file = path.join(dir, n++ ? clean.replace(/(\.[^.]*)?$/, (ext) => `-${n}${ext}`) : clean)
  while (fs.existsSync(file))
  safeWrite(file, data)
  return { path: `${ATTACHMENT_DIR}/${path.basename(file)}`, name: path.basename(file), size: data.length }
}
