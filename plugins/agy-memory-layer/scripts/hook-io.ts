import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

/**
 * Shared non-blocking stdin/stdout, workspace resolution, and rule-cap audit
 * utilities for agy-memory-layer lifecycle hooks and diagnostics.
 *
 * Strict TypeScript `type` aliases only; zero external dependencies.
 */

export const ANTIGRAVITY_RULE_FILE_MAX_BYTES = 24_000
export const HOOK_STDIN_MAX_BYTES = 256 * 1024
export const HOOK_PRE_TOOL_USE_STDIN_MAX_BYTES = 16 * 1024 * 1024
export const HOOK_STDIN_DEFAULT_TIMEOUT_MS = 1500

export class HookStdinLimitError extends Error {
  readonly maxBytes: number
  constructor(maxBytes: number) {
    super(`Hook stdin payload exceeded ${maxBytes} bytes.`)
    this.name = 'HookStdinLimitError'
    this.maxBytes = maxBytes
  }
}

export type HookWorkspacePayload = {
  workspacePaths?: unknown
  workspace_paths?: unknown
  workspaceRoots?: unknown
  workspace_roots?: unknown
  cwd?: unknown
}

export type RuleFileAuditEntry = {
  path: string
  bytes: number
  scope: 'plugin' | 'workspace'
}

export type RuleFilesAuditReport = {
  ruleLimitBytes: number
  pluginRulePath: string
  pluginRuleBytes: number
  pluginRuleExceedsCap: boolean
  oversizedRuleFiles: RuleFileAuditEntry[]
}

export function expandHomePath(rawPath: string, homeDir: string = os.homedir()): string {
  if (rawPath === '~') return homeDir
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.join(homeDir, rawPath.slice(2))
  }
  return rawPath
}

function toComparePath(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function tryRealpathCompare(targetPath: string): string | null {
  try {
    const real = fs.realpathSync(targetPath)
    return process.platform === 'win32' ? real.toLowerCase() : real
  } catch {
    return null
  }
}

function collectCandidateRoots(
  env: NodeJS.ProcessEnv,
  pluginRoot: string,
  homeDir: string,
): Set<string> {
  const roots = new Set<string>()
  const rawCandidates = [
    pluginRoot,
    env.PLUGIN_ROOT,
    env.AGY_PLUGIN_ROOT,
    path.join(homeDir, '.gemini', 'config', 'plugins', 'agy-memory-layer'),
    path.join(homeDir, '.gemini', 'antigravity-cli', 'plugins', 'agy-memory-layer'),
  ]
  for (const candidate of rawCandidates) {
    if (!candidate?.trim()) continue
    const expanded = expandHomePath(candidate.trim(), homeDir)
    roots.add(toComparePath(expanded))
    const real = tryRealpathCompare(expanded)
    if (real) roots.add(real)
  }
  return roots
}

export function isPluginInstallDirectory(
  candidatePath: string,
  options: { env?: NodeJS.ProcessEnv; pluginRoot?: string; homeDir?: string } = {},
): boolean {
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const pluginRoot = options.pluginRoot ?? path.resolve(import.meta.dirname, '..')
  const expanded = expandHomePath(candidatePath, homeDir)
  const knownRoots = collectCandidateRoots(env, pluginRoot, homeDir)
  if (knownRoots.has(toComparePath(expanded))) return true
  const real = tryRealpathCompare(expanded)
  return real ? knownRoots.has(real) : false
}

export function isNonWorkspaceDirectory(
  candidatePath: string,
  options: { env?: NodeJS.ProcessEnv; pluginRoot?: string; homeDir?: string } = {},
): boolean {
  const homeDir = options.homeDir ?? os.homedir()
  const expanded = expandHomePath(candidatePath, homeDir)
  const resolved = path.resolve(expanded)
  if (path.parse(resolved).root === resolved) return true

  const cmpCandidate = toComparePath(resolved)
  const cmpHome = toComparePath(homeDir)
  if (cmpCandidate === cmpHome) return true

  const realCandidate = tryRealpathCompare(resolved)
  const realHome = tryRealpathCompare(homeDir)
  if (realCandidate && realHome && realCandidate === realHome) return true

  return isPluginInstallDirectory(resolved, options)
}

function extractStringArray(value: unknown, homeDir: string): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed) continue
    out.push(expandHomePath(trimmed, homeDir))
  }
  return out
}

export function resolveHookWorkspacePath(
  payload: HookWorkspacePayload,
  options: {
    fallbackCwd?: string
    env?: NodeJS.ProcessEnv
    pluginRoot?: string
    homeDir?: string
  } = {},
): string | undefined {
  const homeDir = options.homeDir ?? os.homedir()
  const roots = [
    ...extractStringArray(payload.workspacePaths, homeDir),
    ...extractStringArray(payload.workspace_paths, homeDir),
    ...extractStringArray(payload.workspaceRoots, homeDir),
    ...extractStringArray(payload.workspace_roots, homeDir),
  ]
  const rawCwd =
    typeof payload.cwd === 'string' && payload.cwd.trim()
      ? expandHomePath(payload.cwd.trim(), homeDir)
      : undefined

  for (const root of roots) {
    if (!isNonWorkspaceDirectory(root, options)) return root
  }
  if (rawCwd && !isNonWorkspaceDirectory(rawCwd, options)) {
    return rawCwd
  }
  if (roots.length > 0) return roots[0]
  if (rawCwd) return rawCwd
  return options.fallbackCwd
}

export function readHookStdin(
  options: {
    stream?: NodeJS.ReadableStream
    timeoutMs?: number
    maxBytes?: number
    rejectOnLimit?: boolean
  } = {},
): Promise<string> {
  const stream = options.stream ?? process.stdin
  const eventStream = stream as unknown as NodeJS.EventEmitter & {
    pause?: () => void
    unref?: () => void
  }
  const timeoutMs = options.timeoutMs ?? HOOK_STDIN_DEFAULT_TIMEOUT_MS
  const maxBytes = options.maxBytes ?? HOOK_STDIN_MAX_BYTES
  const rejectOnLimit = options.rejectOnLimit ?? false

  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = []
    let totalBytes = 0
    let settled = false

    const endsWithCloseBrace = (buf: Buffer): boolean => {
      for (let i = buf.length - 1; i >= 0; i--) {
        const b = buf[i]
        if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue
        return b === 0x7d
      }
      return false
    }

    const hasCompleteJsonObject = (): boolean => {
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text.startsWith('{') || !text.endsWith('}')) return false
      try {
        const parsed: unknown = JSON.parse(text)
        return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      } catch {
        return false
      }
    }

    const ignoreLateError = (): void => {}

    const cleanup = (): void => {
      clearTimeout(timer)
      eventStream.off('data', onData)
      eventStream.off('end', onEnd)
      eventStream.off('close', onEnd)
      eventStream.off('error', onError)
      eventStream.on('error', ignoreLateError)
      if (typeof eventStream.pause === 'function') {
        eventStream.pause()
      }
      if (typeof eventStream.unref === 'function') {
        eventStream.unref()
      }
    }

    const finish = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(Buffer.concat(chunks).toString('utf8'))
    }

    const failLimit = (): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(new HookStdinLimitError(maxBytes))
    }

    const onData = (chunk: Buffer | string): void => {
      if (settled) return
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      const remaining = maxBytes - totalBytes
      if (remaining <= 0) {
        if (rejectOnLimit) {
          failLimit()
        } else {
          finish()
        }
        return
      }
      if (buf.length > remaining) {
        if (rejectOnLimit) {
          failLimit()
          return
        }
        chunks.push(buf.subarray(0, remaining))
        totalBytes += remaining
        finish()
        return
      }
      chunks.push(buf)
      totalBytes += buf.length
      if (endsWithCloseBrace(buf) && hasCompleteJsonObject()) {
        finish()
      }
    }

    const onEnd = (): void => finish()
    const onError = (): void => finish()

    const timer = setTimeout(finish, timeoutMs)
    if (typeof timer.unref === 'function') {
      timer.unref()
    }

    eventStream.on('data', onData)
    eventStream.on('end', onEnd)
    eventStream.on('close', onEnd)
    eventStream.on('error', onError)
  })
}

export function writeHookOutputAndExit(
  payload: string,
  options: {
    stream?: NodeJS.WritableStream
    exitCode?: number
    failsafeMs?: number
  } = {},
): void {
  const stream = options.stream ?? process.stdout
  const exitCode = options.exitCode ?? 0
  const failsafeMs = options.failsafeMs ?? 5_000

  let exited = false
  let failsafe: ReturnType<typeof setTimeout> | undefined
  const done = (): void => {
    if (exited) return
    exited = true
    if (failsafe) clearTimeout(failsafe)
    process.exit(exitCode)
  }

  failsafe = setTimeout(done, failsafeMs)
  if (typeof failsafe.unref === 'function') {
    failsafe.unref()
  }
  stream.on('error', done)
  try {
    stream.write(payload, done)
  } catch {
    done()
  }
}

export function auditRuleFiles(
  options: { pluginRoot?: string; workspacePath?: string; maxBytes?: number } = {},
): RuleFilesAuditReport {
  const pluginRoot = options.pluginRoot ?? path.resolve(import.meta.dirname, '..')
  const maxBytes = options.maxBytes ?? ANTIGRAVITY_RULE_FILE_MAX_BYTES
  const pluginRulePath = path.join(pluginRoot, 'rules', 'AGENTS.md')

  let pluginRuleBytes = 0
  try {
    const st = fs.statSync(pluginRulePath)
    if (st.isFile()) pluginRuleBytes = st.size
  } catch {
    pluginRuleBytes = 0
  }

  const seenCanonical = new Set<string>()
  const oversizedRuleFiles: RuleFileAuditEntry[] = []

  const checkFile = (filePath: string, scope: 'plugin' | 'workspace'): void => {
    try {
      const st = fs.statSync(filePath)
      if (!st.isFile()) return
      const canonical = tryRealpathCompare(filePath) ?? toComparePath(filePath)
      if (seenCanonical.has(canonical)) return
      seenCanonical.add(canonical)
      if (st.size > maxBytes) {
        oversizedRuleFiles.push({ path: filePath, bytes: st.size, scope })
      }
    } catch {
      // Missing or unreadable candidate file is ignored
    }
  }

  const checkMarkdownDir = (dirPath: string, scope: 'plugin' | 'workspace'): void => {
    try {
      const entries = fs.readdirSync(dirPath, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.name.endsWith('.md')) continue
        checkFile(path.join(dirPath, entry.name), scope)
      }
    } catch {
      // Missing directory is ignored
    }
  }

  checkFile(pluginRulePath, 'plugin')
  checkMarkdownDir(path.join(pluginRoot, 'rules'), 'plugin')

  if (options.workspacePath) {
    try {
      const wsStat = fs.statSync(options.workspacePath)
      if (wsStat.isDirectory()) {
        for (const rootRule of ['AGENTS.md', 'GEMINI.md', 'CLAUDE.md']) {
          checkFile(path.join(options.workspacePath, rootRule), 'workspace')
        }
        for (const rulesDir of ['.agent/rules', '.agents/rules', '.gemini/rules']) {
          checkMarkdownDir(path.join(options.workspacePath, rulesDir), 'workspace')
        }
      }
    } catch {
      // Missing or non-directory workspacePath is ignored
    }
  }

  return {
    ruleLimitBytes: maxBytes,
    pluginRulePath,
    pluginRuleBytes,
    pluginRuleExceedsCap: oversizedRuleFiles.some((entry) => entry.scope === 'plugin'),
    oversizedRuleFiles,
  }
}
