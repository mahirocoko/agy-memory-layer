#!/usr/bin/env node

/**
 * Bundled Zero-Dependency MCP Server for agy-memory-layer.
 * Exposes mahiro-pi-compatible root-bound memory tools over stdio JSON-RPC 2.0:
 * - agent_memory_read
 * - agent_memory_edit
 * - agent_memory_commit
 * - agent_memory_manage
 * - agent_memory_reflect
 * - continuity_recall
 *
 * Strict TypeScript `type` aliases only; zero external dependencies.
 */

import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDirectCliInvocation } from './cli-entrypoint.ts'
import {
  commitMemoryDraft,
  editMemory,
  getActiveDraftOverlay,
  getProjectedSharedOverlay,
  type ManageAction,
  MemoryEngineError,
  manageMemory,
} from './memory-engine.ts'
import { reflectMemory } from './memory-reflect.ts'
import { type MemoryReadArgs, readMemory } from './memory-retrieval.ts'
import { MemorySchemaError } from './memory-schema.ts'
import { type RecallSearchMode, searchRecall } from './recall-engine.ts'
import type { ReflectionTrigger } from './reflection-policy.ts'
import { resolveProjectSlug } from './workspace-identity.ts'

export type SchemaCompatMode = 'standard' | 'minimal'

export type McpServerContext = {
  memoryRoot?: string
  workspacePath?: string
  rootsWorkspacePath?: string
  schemaCompat?: SchemaCompatMode
}

export type RecallHitPayload = {
  convId: string
  shortId: string
  mtime: string
  score: number
  bm25Score: number
  vectorScore: number
  matchedKeywords: string[]
  firstPrompt: string
  snippet: string
  stepCount: number
}

export type RecallToolPayload = {
  authority: string
  mode: RecallSearchMode
  count: number
  totalMatches?: number
  truncated?: boolean
  hits: RecallHitPayload[]
}

export type McpStdioServerOptions = {
  context?: McpServerContext
  maxFrameBytes?: number
  rootsTimeoutMs?: number
  onEnd?: () => void
}

export type JsonRpcRequest = {
  jsonrpc?: string
  id?: string | number | null
  method: string
  params?: Record<string, unknown>
}

export type JsonRpcResponse = {
  jsonrpc: '2.0'
  id: string | number | null
  result?: unknown
  error?: {
    code: number
    message: string
    data?: unknown
  }
}

export type McpToolDefinition = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export const MCP_INLINE_TARGET_BYTES = 8_800
export const MAX_MCP_FRAME_BYTES = 64 * 1024 * 1024
export const MAX_MCP_HEADER_BYTES = 16 * 1024
export const ROOTS_REQUEST_TIMEOUT_MS = 1000

const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  '2024-11-05',
  '2025-03-26',
  '2025-06-18',
  '2025-11-25',
])

const MINIMAL_SCHEMA_STRIPPED_KEYWORDS = new Set([
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'additionalProperties',
])

export function parseSchemaCompatMode(raw: unknown): SchemaCompatMode | null {
  if (typeof raw !== 'string') return null
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'standard' || normalized === 'minimal') return normalized
  return null
}

export function sanitizeSchemaToMinimalSubset(
  node: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(node)) {
    if (MINIMAL_SCHEMA_STRIPPED_KEYWORDS.has(key)) continue
    if (key === 'type' && Array.isArray(value)) {
      const nonNull = value.filter(
        (item): item is string => typeof item === 'string' && item !== 'null',
      )
      out.type = nonNull.length === 1 ? nonNull[0] : value
      continue
    }
    if (
      key === 'properties' &&
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value)
    ) {
      const props: Record<string, unknown> = {}
      for (const [propName, propSchema] of Object.entries(value as Record<string, unknown>)) {
        props[propName] =
          propSchema !== null && typeof propSchema === 'object' && !Array.isArray(propSchema)
            ? sanitizeSchemaToMinimalSubset(propSchema as Record<string, unknown>)
            : propSchema
      }
      out.properties = props
    } else if (
      key === 'items' &&
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value)
    ) {
      out.items = sanitizeSchemaToMinimalSubset(value as Record<string, unknown>)
    } else if (Array.isArray(value)) {
      out[key] = value.map((item) =>
        item !== null && typeof item === 'object' && !Array.isArray(item)
          ? sanitizeSchemaToMinimalSubset(item as Record<string, unknown>)
          : item,
      )
    } else if (value !== null && typeof value === 'object') {
      out[key] = sanitizeSchemaToMinimalSubset(value as Record<string, unknown>)
    } else {
      out[key] = value
    }
  }
  return out
}

function readPluginManifest(): { name: string; version: string } {
  try {
    const manifestPath = path.resolve(import.meta.dirname, '..', 'plugin.json')
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as {
      name?: unknown
      version?: unknown
    }
    return {
      name: typeof parsed.name === 'string' && parsed.name ? parsed.name : 'agy-memory-layer',
      version: typeof parsed.version === 'string' && parsed.version ? parsed.version : '1.26.0',
    }
  } catch {
    return { name: 'agy-memory-layer', version: '1.26.0' }
  }
}

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'agent_memory_read',
    description:
      'Read private maintained memory in MemFS (~/.gemini/memory/). Mutually exclusive modes: {} lists authorized files; {path, offset?, limit?} pages a file by Unicode code points or pages a directory newest-first with child index previews; {topic, offset?, limit?} lists namespaces ("", "*", "system", "reference", "projects/<id>"); {query, offset?, limit?} runs bounded Thai/English lexical search with | or OR clauses.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: {
          type: 'string',
          description:
            'Relative memory file or directory path (e.g. "Core.md", "reference", "projects/my-app/system/overview.md").',
        },
        query: {
          type: 'string',
          description:
            'Bounded Thai/English lexical search query (supports | or OR disjunctions, max 256 bytes, max 16 terms).',
        },
        topic: {
          type: 'string',
          description:
            'Namespace selector ("", "*", "system", "system/human", "reference", "procedures", "projects/<id>", etc.).',
        },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 4096 },
        workspace: { type: 'string', description: 'Optional workspace path override.' },
        includeDraft: {
          type: 'boolean',
          description: 'Overlay active uncommitted draft edits when reading (default true).',
        },
      },
    },
  },
  {
    name: 'agent_memory_edit',
    description:
      'Stage or commit an edit in private MemFS (~/.gemini/memory/) with CAS expectedHash, surgical modes (replace, patch, append + optional section), Lossless Retention Guard, read_only protection, and secret scanning. Pass commit: true on single-file edits to auto-sync parent <dir>/index.md + root index.md and commit immediately.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['path', 'expectedHash'],
      properties: {
        path: { type: 'string', description: 'Target relative path in MemFS.' },
        expectedHash: {
          type: ['string', 'null'],
          description:
            'Whole-file SHA-256 hash from agent_memory_read, or null when creating a new file.',
        },
        text: {
          type: ['string', 'null'],
          description:
            'Full replacement text (replace), text to append (append), or null to remove a file.',
        },
        mode: {
          type: 'string',
          enum: ['replace', 'patch', 'append'],
          description: 'Edit mode (default replace).',
        },
        oldText: {
          type: 'string',
          description: 'Exact unique substring to replace in patch mode.',
        },
        newText: { type: 'string', description: 'Replacement text for patch mode.' },
        section: { type: 'string', description: 'Optional Markdown heading name for append mode.' },
        commit: {
          type: 'boolean',
          description:
            'When true, auto-syncs <dir>/index.md and root index.md and commits atomically.',
        },
        allowShrink: {
          type: 'boolean',
          description: 'Explicitly allow shrinking a protected system file when justified.',
        },
        message: { type: 'string', description: 'Commit message when commit: true.' },
        draftId: { type: 'string', description: 'Optional draft ID for multi-file drafts.' },
        workspace: { type: 'string', description: 'Optional workspace path override.' },
      },
    },
  },
  {
    name: 'agent_memory_commit',
    description:
      'Atomically commit staged draft edits against base revision with Lossless Retention Guard, read_only guard, and secret scan.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['revision'],
      properties: {
        revision: {
          type: ['string', 'null'],
          description: 'Expected MemFS HEAD commit SHA (or null for initial empty repo).',
        },
        draftId: {
          type: 'string',
          description: 'Optional draft ID (defaults to the sole active draft).',
        },
        message: { type: 'string', description: 'Git commit message.' },
        allowShrink: {
          type: 'boolean',
          description: 'Explicitly allow shrinking protected files when justified.',
        },
        workspace: { type: 'string', description: 'Optional workspace path override.' },
      },
    },
  },
  {
    name: 'agent_memory_manage',
    description:
      'Manage and inspect MemFS: status, doctor (links/indexes/frontmatter/budget audit), palace (JSON structure), palace_export (offline single-file HTML), history (scoped Git log + diffs), init (non-destructive Tiered v2 setup), migrate-v2 (explicit dryRun/apply upgrade), cleanup (discard stale drafts), remember (quick note), policy (get/set reflection policy).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: [
            'status',
            'doctor',
            'palace',
            'palace_export',
            'history',
            'init',
            'migrate-v2',
            'cleanup',
            'remember',
            'policy',
          ],
        },
        workspace: { type: 'string' },
        text: { type: 'string', description: 'Note text for remember action.' },
        path: { type: 'string', description: 'Optional target path for remember action.' },
        section: {
          type: 'string',
          description: 'Optional Markdown heading name for remember action.',
        },
        dryRun: {
          type: 'boolean',
          description: 'Preview init or migrate-v2 without modifying MemFS.',
        },
        outputPath: { type: 'string', description: 'Optional HTML output path for palace_export.' },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 32 },
        trigger: { type: 'string', enum: ['off', 'step-count'] },
        stepCountThreshold: { type: 'integer', minimum: 1, maximum: 100000 },
        model: { type: 'string', description: 'Reflection model ("inherit" or exact model id).' },
      },
    },
  },
  {
    name: 'agent_memory_reflect',
    description:
      'Prepare or run model-flexible Tiered v2 memory reflection. Defaults to mode="plan" (bounded active snapshot + transcript excerpt + curation doctrine for direct agent_memory_edit) or mode="mark_reflected" to reset pending step count, or mode="apply" with explicit confirmation.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        assignment: { type: 'string', description: 'Focused reflection goal or topic.' },
        conversationId: {
          type: 'string',
          description: 'Optional Antigravity conversation ID to inspect.',
        },
        mode: {
          type: 'string',
          enum: ['plan', 'apply', 'mark_reflected'],
          description: 'Reflection mode (default: plan).',
        },
        model: {
          type: 'string',
          description: 'Optional model override (defaults to policy/inherited model).',
        },
        maxOperations: { type: 'integer', minimum: 1, maximum: 8 },
        workspace: { type: 'string' },
      },
    },
  },
  {
    name: 'continuity_recall',
    description:
      'Search historical Antigravity conversation transcripts using Hybrid BM25 + subword n-gram similarity. Results are non-binding historical evidence only, never standing policy or current authorization.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', minLength: 1 },
        mode: { type: 'string', enum: ['hybrid', 'semantic', 'keyword'] },
        limit: { type: 'integer', minimum: 1, maximum: 20 },
        excludeConversationIds: { type: 'array', items: { type: 'string' } },
      },
    },
  },
]

function resolveDefaults(args: Record<string, unknown>, context: McpServerContext) {
  const memoryRoot =
    context.memoryRoot || process.env.AGY_MEMORY_DIR || path.join(os.homedir(), '.gemini', 'memory')
  const workspacePath =
    (typeof args.workspace === 'string' && args.workspace.trim()) ||
    context.workspacePath ||
    process.env.AGY_WORKSPACE ||
    context.rootsWorkspacePath ||
    process.cwd()
  const projectSlug = resolveProjectSlug(workspacePath, memoryRoot)
  return { memoryRoot, workspacePath, projectSlug }
}

export function getToolsList(schemaCompat: SchemaCompatMode = 'standard'): McpToolDefinition[] {
  if (schemaCompat === 'minimal') {
    return MCP_TOOLS.map((tool) => ({
      ...tool,
      inputSchema: sanitizeSchemaToMinimalSubset(tool.inputSchema),
    }))
  }
  return MCP_TOOLS
}

function truncateCodePoints(text: string, maxCodePoints: number): string {
  if (maxCodePoints <= 0) return ''
  const chars = Array.from(text)
  if (chars.length <= maxCodePoints) return text
  if (maxCodePoints === 1) return '…'
  return `${chars.slice(0, maxCodePoints - 1).join('')}…`
}

export function compactRecallPayloadToBudget(
  payload: RecallToolPayload,
  maxBytes: number = MCP_INLINE_TARGET_BYTES,
): RecallToolPayload {
  const serializedInitial = JSON.stringify(payload)
  if (Buffer.byteLength(serializedInitial, 'utf8') <= maxBytes) {
    return payload
  }

  const totalMatches = payload.totalMatches ?? payload.hits.length
  const shrinkStages: Array<{ snippet: number; prompt: number }> = [
    { snippet: 240, prompt: 160 },
    { snippet: 140, prompt: 100 },
    { snippet: 80, prompt: 60 },
    { snippet: 40, prompt: 0 },
    { snippet: 0, prompt: 0 },
  ]

  let bestHits = payload.hits
  for (const stage of shrinkStages) {
    bestHits = payload.hits.map((hit) => ({
      ...hit,
      snippet: truncateCodePoints(hit.snippet, stage.snippet),
      firstPrompt: truncateCodePoints(hit.firstPrompt, stage.prompt),
    }))
    const candidate: RecallToolPayload = {
      ...payload,
      count: bestHits.length,
      totalMatches,
      truncated: true,
      hits: bestHits,
    }
    if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= maxBytes) {
      return candidate
    }
  }

  for (let keep = bestHits.length - 1; keep >= 0; keep--) {
    const sliced = bestHits.slice(0, keep)
    const candidate: RecallToolPayload = {
      ...payload,
      count: sliced.length,
      totalMatches,
      truncated: true,
      hits: sliced,
    }
    if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= maxBytes) {
      return candidate
    }
  }

  return {
    ...payload,
    count: 0,
    totalMatches,
    truncated: true,
    hits: [],
  }
}

type PropertyJsonSchema = {
  type?: string | string[]
  enum?: readonly unknown[]
  minimum?: number
  maximum?: number
  minLength?: number
  items?: { type?: string }
}

function matchesSchemaType(value: unknown, schemaType: string): boolean {
  switch (schemaType) {
    case 'string':
      return typeof value === 'string'
    case 'boolean':
      return typeof value === 'boolean'
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value)
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'null':
      return value === null
    case 'array':
      return Array.isArray(value)
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value)
    default:
      return false
  }
}

function parseToolArgumentsObject(rawArgs: unknown, toolName: string): Record<string, unknown> {
  if (rawArgs === undefined || rawArgs === null) {
    return {}
  }
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim()
    if (!trimmed.startsWith('{')) {
      throw new MemorySchemaError('INVALID_ARGUMENTS', `${toolName} arguments must be an object.`)
    }
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new MemorySchemaError('INVALID_ARGUMENTS', `${toolName} arguments must be an object.`)
      }
      return parsed as Record<string, unknown>
    } catch (error) {
      if (error instanceof MemorySchemaError) throw error
      throw new MemorySchemaError('INVALID_ARGUMENTS', `${toolName} arguments must be valid JSON.`)
    }
  }
  if (typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    throw new MemorySchemaError('INVALID_ARGUMENTS', `${toolName} arguments must be an object.`)
  }
  return rawArgs as Record<string, unknown>
}

function assertAllowedToolArgs(toolName: string, rawArgs: unknown): Record<string, unknown> {
  const parsedArgs = parseToolArgumentsObject(rawArgs, toolName)
  const args: Record<string, unknown> = { ...parsedArgs }
  if (Object.hasOwn(args, 'toolSummary') && typeof args.toolSummary === 'string') {
    delete args.toolSummary
  }
  const tool = MCP_TOOLS.find((candidate) => candidate.name === toolName)
  if (!tool) {
    throw new MemorySchemaError('INVALID_ARGUMENTS', `Unknown tool: ${toolName}`)
  }
  const schema = tool.inputSchema as {
    required?: readonly string[]
    properties?: Record<string, PropertyJsonSchema>
  }
  const properties = schema.properties ?? {}
  if (Array.isArray(schema.required)) {
    for (const reqKey of schema.required) {
      if (!Object.hasOwn(args, reqKey) || args[reqKey] === undefined) {
        throw new MemorySchemaError(
          'INVALID_ARGUMENTS',
          `${toolName}: missing required argument "${reqKey}".`,
        )
      }
    }
  }
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(properties, key)) {
      throw new MemorySchemaError('INVALID_ARGUMENTS', `${toolName}: unknown argument "${key}".`)
    }
    let value = args[key]
    if (value === undefined) continue
    const prop = properties[key]
    if (!prop) continue
    if (key === 'excludeConversationIds' && typeof value === 'string' && prop.type === 'array') {
      try {
        const decoded: unknown = JSON.parse(value.trim())
        if (!Array.isArray(decoded)) {
          throw new MemorySchemaError(
            'INVALID_ARGUMENTS',
            `${toolName}: argument "${key}" must be an array of strings.`,
          )
        }
        value = decoded
        args[key] = decoded
      } catch (error) {
        if (error instanceof MemorySchemaError) throw error
        throw new MemorySchemaError(
          'INVALID_ARGUMENTS',
          `${toolName}: argument "${key}" must be a JSON string array.`,
        )
      }
    }
    if (prop.type !== undefined) {
      const allowedTypes = Array.isArray(prop.type) ? prop.type : [prop.type]
      if (!allowedTypes.some((t) => matchesSchemaType(value, t))) {
        throw new MemorySchemaError(
          'INVALID_ARGUMENTS',
          `${toolName}: argument "${key}" must be of type ${allowedTypes.join(' | ')}.`,
        )
      }
    }
    if (Array.isArray(prop.enum) && !prop.enum.includes(value)) {
      throw new MemorySchemaError(
        'INVALID_ARGUMENTS',
        `${toolName}: argument "${key}" must be one of: ${prop.enum.join(', ')}.`,
      )
    }
    if (typeof value === 'string' && typeof prop.minLength === 'number') {
      if (value.length < prop.minLength) {
        throw new MemorySchemaError(
          'INVALID_ARGUMENTS',
          `${toolName}: argument "${key}" must have length >= ${prop.minLength}.`,
        )
      }
    }
    if (typeof value === 'number') {
      if (typeof prop.minimum === 'number' && value < prop.minimum) {
        throw new MemorySchemaError(
          'INVALID_ARGUMENTS',
          `${toolName}: argument "${key}" must be >= ${prop.minimum}.`,
        )
      }
      if (typeof prop.maximum === 'number' && value > prop.maximum) {
        throw new MemorySchemaError(
          'INVALID_ARGUMENTS',
          `${toolName}: argument "${key}" must be <= ${prop.maximum}.`,
        )
      }
    }
    if (Array.isArray(value) && prop.items?.type === 'string') {
      if (value.some((entry) => typeof entry !== 'string')) {
        throw new MemorySchemaError(
          'INVALID_ARGUMENTS',
          `${toolName}: all elements of "${key}" must be strings.`,
        )
      }
    }
  }
  return args
}

async function executeToolCall(
  name: string,
  rawArgs: unknown,
  context: McpServerContext,
): Promise<unknown> {
  const args = assertAllowedToolArgs(name, rawArgs)
  const { memoryRoot, workspacePath, projectSlug } = resolveDefaults(args, context)

  switch (name) {
    case 'agent_memory_read': {
      const readArgs: MemoryReadArgs = {
        ...(args.path !== undefined ? { path: args.path as string } : {}),
        ...(args.query !== undefined ? { query: args.query as string } : {}),
        ...(args.topic !== undefined ? { topic: args.topic as string } : {}),
        ...(args.offset !== undefined ? { offset: args.offset as number } : {}),
        ...(args.limit !== undefined ? { limit: args.limit as number } : {}),
      }
      const includeDraft = args.includeDraft !== false
      const draftOverlay = includeDraft ? getActiveDraftOverlay(memoryRoot) : undefined
      const projectedOverrides = getProjectedSharedOverlay(memoryRoot)
      return readMemory(memoryRoot, readArgs, { draftOverlay, projectedOverrides })
    }

    case 'agent_memory_edit': {
      if (typeof args.path !== 'string') {
        throw new MemorySchemaError('INVALID_ARGUMENTS', 'agent_memory_edit requires string path.')
      }
      if (args.expectedHash !== null && typeof args.expectedHash !== 'string') {
        throw new MemorySchemaError(
          'INVALID_ARGUMENTS',
          'agent_memory_edit requires expectedHash (string or null).',
        )
      }
      return editMemory({
        memoryRoot,
        projectSlug,
        path: args.path,
        expectedHash: args.expectedHash,
        ...(args.text !== undefined ? { text: args.text as string | null } : {}),
        ...(typeof args.mode === 'string'
          ? { mode: args.mode as 'replace' | 'patch' | 'append' }
          : {}),
        ...(typeof args.oldText === 'string' ? { oldText: args.oldText } : {}),
        ...(typeof args.newText === 'string' ? { newText: args.newText } : {}),
        ...(typeof args.section === 'string' ? { section: args.section } : {}),
        ...(typeof args.commit === 'boolean' ? { commit: args.commit } : {}),
        ...(typeof args.allowShrink === 'boolean' ? { allowShrink: args.allowShrink } : {}),
        ...(typeof args.message === 'string' ? { message: args.message } : {}),
        ...(typeof args.draftId === 'string' ? { draftId: args.draftId } : {}),
      })
    }

    case 'agent_memory_commit': {
      if (args.revision !== null && typeof args.revision !== 'string') {
        throw new MemorySchemaError(
          'INVALID_ARGUMENTS',
          'agent_memory_commit requires revision (string or null).',
        )
      }
      return commitMemoryDraft({
        memoryRoot,
        revision: args.revision,
        ...(typeof args.draftId === 'string' ? { draftId: args.draftId } : {}),
        ...(typeof args.message === 'string' ? { message: args.message } : {}),
        ...(typeof args.allowShrink === 'boolean' ? { allowShrink: args.allowShrink } : {}),
      })
    }

    case 'agent_memory_manage': {
      if (typeof args.action !== 'string') {
        throw new MemorySchemaError('INVALID_ARGUMENTS', 'agent_memory_manage requires action.')
      }
      return manageMemory({
        memoryRoot,
        workspacePath,
        projectSlug,
        action: args.action as ManageAction,
        ...(typeof args.text === 'string' ? { text: args.text } : {}),
        ...(typeof args.path === 'string' ? { path: args.path } : {}),
        ...(typeof args.section === 'string' ? { section: args.section } : {}),
        ...(typeof args.dryRun === 'boolean' ? { dryRun: args.dryRun } : {}),
        ...(typeof args.outputPath === 'string' ? { outputPath: args.outputPath } : {}),
        ...(typeof args.offset === 'number' ? { offset: args.offset } : {}),
        ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
        ...(args.trigger === 'off' || args.trigger === 'step-count'
          ? { trigger: args.trigger as ReflectionTrigger }
          : {}),
        ...(typeof args.stepCountThreshold === 'number'
          ? { stepCountThreshold: args.stepCountThreshold }
          : {}),
        ...(typeof args.model === 'string' ? { model: args.model } : {}),
      })
    }

    case 'agent_memory_reflect': {
      return reflectMemory({
        memoryRoot,
        projectSlug,
        workspacePath,
        ...(typeof args.assignment === 'string' ? { assignment: args.assignment } : {}),
        ...(typeof args.conversationId === 'string' ? { conversationId: args.conversationId } : {}),
        ...(args.mode === 'plan' || args.mode === 'apply' || args.mode === 'mark_reflected'
          ? { mode: args.mode }
          : {}),
        ...(typeof args.model === 'string' ? { model: args.model } : {}),
        ...(typeof args.maxOperations === 'number' ? { maxOperations: args.maxOperations } : {}),
      })
    }

    case 'continuity_recall': {
      if (typeof args.query !== 'string' || !args.query.trim()) {
        throw new MemorySchemaError(
          'INVALID_ARGUMENTS',
          'continuity_recall requires non-empty query.',
        )
      }
      const mode: RecallSearchMode =
        args.mode === 'semantic' || args.mode === 'keyword' || args.mode === 'hybrid'
          ? args.mode
          : 'hybrid'
      const limit =
        typeof args.limit === 'number' && Number.isInteger(args.limit)
          ? Math.min(20, Math.max(1, args.limit))
          : 5
      const excludeConversationIds = Array.isArray(args.excludeConversationIds)
        ? args.excludeConversationIds.filter((id): id is string => typeof id === 'string')
        : undefined
      const envConvId = process.env.ANTIGRAVITY_CONVERSATION_ID || process.env.AGY_CONVERSATION_ID
      const mergedExcludes =
        envConvId && !(excludeConversationIds ?? []).includes(envConvId)
          ? [...(excludeConversationIds ?? []), envConvId]
          : excludeConversationIds

      const hits = await searchRecall(args.query, {
        mode,
        limit,
        excludeConversationIds: mergedExcludes,
      })
      return compactRecallPayloadToBudget({
        authority: 'non-binding historical evidence only',
        mode,
        count: hits.length,
        hits: hits.map((hit) => ({
          convId: hit.convId,
          shortId: hit.shortId,
          mtime: hit.mtime.toISOString(),
          score: hit.score,
          bm25Score: hit.bm25Score,
          vectorScore: hit.vectorScore,
          matchedKeywords: hit.matchedKeywords,
          firstPrompt: hit.firstPrompt,
          snippet: hit.snippet,
          stepCount: hit.stepCount,
        })),
      })
    }

    default:
      throw new MemorySchemaError('INVALID_ARGUMENTS', `Unknown tool: ${name}`)
  }
}

function formatToolError(error: unknown): {
  error: true
  code: string
  message: string
  details?: Record<string, unknown>
} {
  if (error instanceof MemoryEngineError) {
    return {
      error: true,
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    }
  }
  if (error instanceof MemorySchemaError) {
    return { error: true, code: error.code, message: error.message }
  }
  return {
    error: true,
    code: 'ERROR',
    message: error instanceof Error ? error.message : String(error),
  }
}

export async function handleMcpMessage(
  rawInput: string | JsonRpcRequest,
  context: McpServerContext = {},
): Promise<JsonRpcResponse | null> {
  let parsedInput: unknown = rawInput
  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim()
    if (!trimmed) return null
    try {
      parsedInput = JSON.parse(trimmed)
    } catch {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: invalid JSON.' },
      }
    }
  }
  if (!parsedInput || typeof parsedInput !== 'object' || Array.isArray(parsedInput)) {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request: expected a JSON-RPC object.' },
    }
  }
  const req = parsedInput as JsonRpcRequest

  const hasId = Object.hasOwn(req, 'id') && req.id !== undefined
  const id = hasId ? (req.id as string | number | null) : null
  const method = req.method

  if (typeof method !== 'string' || !method.trim()) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32600, message: 'Invalid Request: missing method.' },
    }
  }

  if (!hasId) {
    // Notification (e.g., notifications/initialized, notifications/cancelled): no reply
    return null
  }

  if (method === 'initialize') {
    const manifest = readPluginManifest()
    const clientVersion =
      typeof req.params?.protocolVersion === 'string' ? req.params.protocolVersion : '2025-03-26'
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(clientVersion)
      ? clientVersion
      : '2025-03-26'
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: {
          name: manifest.name,
          version: manifest.version,
        },
      },
    }
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} }
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: getToolsList(context.schemaCompat ?? 'standard') },
    }
  }

  if (method === 'resources/list') {
    return { jsonrpc: '2.0', id, result: { resources: [] } }
  }

  if (method === 'resources/templates/list') {
    return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } }
  }

  if (method === 'prompts/list') {
    return { jsonrpc: '2.0', id, result: { prompts: [] } }
  }

  if (method === 'tools/call') {
    const params = req.params ?? {}
    const toolName = typeof params.name === 'string' ? params.name : ''
    try {
      const output = await executeToolCall(toolName, params.arguments, context)
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(output) }],
        },
      }
    } catch (error) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(formatToolError(error)) }],
          isError: true,
        },
      }
    }
  }

  return {
    jsonrpc: '2.0',
    id,
    error: {
      code: -32601,
      message: `Method not found: ${String(method)}`,
    },
  }
}

function extractFirstWorkspaceDirFromRoots(result: unknown): string | undefined {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return undefined
  const roots = (result as { roots?: unknown }).roots
  if (!Array.isArray(roots)) return undefined
  for (const entry of roots) {
    if (!entry || typeof entry !== 'object') continue
    const uri = (entry as { uri?: unknown }).uri
    if (typeof uri !== 'string' || !uri.startsWith('file://')) continue
    try {
      const fsPath = fileURLToPath(uri)
      if (fs.existsSync(fsPath) && fs.statSync(fsPath).isDirectory()) {
        return fsPath
      }
    } catch {
      // Skip malformed or inaccessible root URI
    }
  }
  return undefined
}

function shouldRequestWorkspaceRoots(rawArgs: unknown, context: McpServerContext): boolean {
  if (context.workspacePath || process.env.AGY_WORKSPACE) return false
  if (rawArgs === undefined || rawArgs === null) return true
  try {
    const parsed = parseToolArgumentsObject(rawArgs, 'tools/call')
    return !(typeof parsed.workspace === 'string' && parsed.workspace.trim().length > 0)
  } catch {
    return false
  }
}

export function runMcpStdioServer(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
  options: McpStdioServerOptions = {},
): void {
  const maxFrameBytes = options.maxFrameBytes ?? MAX_MCP_FRAME_BYTES
  const rootsTimeoutMs = options.rootsTimeoutMs ?? ROOTS_REQUEST_TIMEOUT_MS
  const mutableContext: McpServerContext = { ...(options.context ?? {}) }

  let buffer = Buffer.alloc(0)
  let discardingOversizedLine = false
  let discardingContentBytes = 0
  let stdinEnded = false
  let inFlight = 0
  let endTriggered = false

  let clientSupportsRoots = false
  let rootsDirty = false
  let rootsSeq = 0
  const pendingRoots = new Map<string, NodeJS.Timeout>()
  const rootsWaiters = new Set<() => void>()

  let pendingInitCount = 0
  const postInitOutgoingQueue: Array<() => void> = []
  let activeOutgoingQueue: Array<() => void> | null = null

  const triggerEnd = (): void => {
    if (endTriggered) return
    endTriggered = true
    options.onEnd?.()
  }

  const isInitRequestObj = (item: unknown): boolean => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false
    const candidate = item as { method?: unknown; id?: unknown }
    return (
      candidate.method === 'initialize' &&
      Object.hasOwn(candidate, 'id') &&
      candidate.id !== undefined
    )
  }

  const flushPostInitQueue = (): void => {
    if (pendingInitCount > 0) return
    while (postInitOutgoingQueue.length > 0) {
      const task = postInitOutgoingQueue.shift()
      try {
        task?.()
      } catch {
        // Ignore write failures on closed stdout
      }
    }
  }

  const writeFrame = (
    payload: unknown,
    useContentLength: boolean,
    onFlushed?: () => void,
  ): void => {
    const json = JSON.stringify(payload)
    const frame = useContentLength
      ? `Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`
      : `${json}\n`

    if (onFlushed) {
      try {
        output.write(frame, () => onFlushed())
      } catch {
        onFlushed()
      }
      return
    }

    try {
      output.write(frame)
    } catch {
      // Ignore write failures on closed stdout
    }
  }

  const notifyRootsWaitersIfIdle = (): void => {
    if (pendingRoots.size > 0 && !stdinEnded) return
    for (const resolve of [...rootsWaiters]) {
      rootsWaiters.delete(resolve)
      resolve()
    }
  }

  const settleAllPendingRoots = (): void => {
    for (const [id, timer] of pendingRoots.entries()) {
      clearTimeout(timer)
      pendingRoots.delete(id)
    }
    notifyRootsWaitersIfIdle()
  }

  const requestRoots = (useContentLength: boolean): void => {
    const id = `agy-memory-roots-${++rootsSeq}`
    const timer = setTimeout(() => {
      pendingRoots.delete(id)
      notifyRootsWaitersIfIdle()
    }, rootsTimeoutMs)
    if (typeof timer.unref === 'function') {
      timer.unref()
    }
    pendingRoots.set(id, timer)

    const emit = (): void => {
      if (!pendingRoots.has(id)) return
      writeFrame({ jsonrpc: '2.0', id, method: 'roots/list' }, useContentLength)
    }

    if (activeOutgoingQueue) {
      activeOutgoingQueue.push(emit)
    } else if (pendingInitCount > 0) {
      postInitOutgoingQueue.push(emit)
    } else {
      emit()
    }
  }

  const waitForRoots = (): Promise<void> => {
    if (activeOutgoingQueue && activeOutgoingQueue.length > 0) {
      const tasks = activeOutgoingQueue.splice(0, activeOutgoingQueue.length)
      if (pendingInitCount > 0) {
        postInitOutgoingQueue.push(...tasks)
      } else {
        for (const task of tasks) {
          try {
            task()
          } catch {
            // Ignore closed stream write errors
          }
        }
      }
    }
    if (pendingRoots.size === 0 || stdinEnded) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      rootsWaiters.add(resolve)
    })
  }

  const handleSingleObject = async (
    obj: Record<string, unknown>,
    useContentLength: boolean,
    deferRoots = false,
  ): Promise<JsonRpcResponse | null> => {
    const hasMethod = typeof obj.method === 'string' && obj.method.trim().length > 0
    if (
      !hasMethod &&
      Object.hasOwn(obj, 'id') &&
      (typeof obj.id === 'string' || typeof obj.id === 'number')
    ) {
      const idStr = String(obj.id)
      if (pendingRoots.has(idStr)) {
        const timer = pendingRoots.get(idStr)
        if (timer) clearTimeout(timer)
        pendingRoots.delete(idStr)
        if (Object.hasOwn(obj, 'result')) {
          const dir = extractFirstWorkspaceDirFromRoots(obj.result)
          if (dir) mutableContext.rootsWorkspacePath = dir
        }
        notifyRootsWaitersIfIdle()
        return null
      }
    }

    const req = obj as JsonRpcRequest
    const hasId = Object.hasOwn(req, 'id') && req.id !== undefined

    if (req.method === 'initialize') {
      const caps = req.params?.capabilities
      if (
        caps &&
        typeof caps === 'object' &&
        !Array.isArray(caps) &&
        Object.hasOwn(caps, 'roots')
      ) {
        clientSupportsRoots = true
        rootsDirty = true
      }
    } else if (
      !hasId &&
      (req.method === 'notifications/initialized' ||
        req.method === 'notifications/roots/list_changed')
    ) {
      if (clientSupportsRoots) {
        rootsDirty = true
      }
    } else if (!deferRoots && hasId && req.method === 'tools/call') {
      const rawArgs = req.params?.arguments
      if (
        clientSupportsRoots &&
        !stdinEnded &&
        shouldRequestWorkspaceRoots(rawArgs, mutableContext)
      ) {
        if (rootsDirty) {
          rootsDirty = false
          requestRoots(useContentLength)
        }
        await waitForRoots()
      }
    }

    return handleMcpMessage(req, mutableContext)
  }

  const dispatchRawJson = (rawText: string, useContentLength: boolean): void => {
    let parsed: unknown
    try {
      parsed = JSON.parse(rawText)
    } catch {
      writeFrame(
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error: invalid JSON.' },
        },
        useContentLength,
      )
      return
    }

    if (Array.isArray(parsed)) {
      if (parsed.length === 0) {
        writeFrame(
          {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Invalid Request: empty batch.' },
          },
          useContentLength,
        )
        return
      }
      inFlight++
      const batchHasInit = parsed.some((item) => isInitRequestObj(item))
      let batchInitReleased = false
      let batchInitHandedOffToWrite = false
      const releaseBatchInit = (): void => {
        if (batchInitReleased) return
        batchInitReleased = true
        pendingInitCount = Math.max(0, pendingInitCount - 1)
        flushPostInitQueue()
      }
      if (batchHasInit) {
        pendingInitCount++
      }

      const batchQueue: Array<() => void> = []
      activeOutgoingQueue = batchQueue
      const work = Promise.all(
        parsed.map(async (item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) {
            return {
              jsonrpc: '2.0' as const,
              id: null,
              error: { code: -32600, message: 'Invalid Request: expected a JSON-RPC object.' },
            }
          }
          return handleSingleObject(item as Record<string, unknown>, useContentLength, batchHasInit)
        }),
      )
      activeOutgoingQueue = null
      if (batchQueue.length > 0) {
        if (pendingInitCount > 0) {
          postInitOutgoingQueue.push(...batchQueue)
        } else {
          for (const task of batchQueue) {
            try {
              task()
            } catch {
              // Ignore closed stream write errors
            }
          }
        }
      }
      void work
        .then((responses) => {
          const nonNull = responses.filter((r): r is JsonRpcResponse => r !== null)
          if (nonNull.length > 0) {
            if (batchHasInit) {
              batchInitHandedOffToWrite = true
              writeFrame(nonNull, useContentLength, releaseBatchInit)
            } else {
              writeFrame(nonNull, useContentLength)
            }
          } else if (batchHasInit) {
            releaseBatchInit()
          }
        })
        .catch((error) => {
          console.error(
            'agy-memory-mcp error:',
            error instanceof Error ? error.message : String(error),
          )
        })
        .finally(() => {
          if (batchHasInit && !batchInitHandedOffToWrite) {
            releaseBatchInit()
          }
          inFlight--
          if (stdinEnded && inFlight === 0) triggerEnd()
        })
      return
    }

    if (!parsed || typeof parsed !== 'object') {
      writeFrame(
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid Request: expected a JSON-RPC object.' },
        },
        useContentLength,
      )
      return
    }

    inFlight++
    const reqObj = parsed as Record<string, unknown>
    const reservesInit = isInitRequestObj(reqObj)
    let initReleased = false
    let initHandedOffToWrite = false
    const releaseInit = (): void => {
      if (initReleased) return
      initReleased = true
      pendingInitCount = Math.max(0, pendingInitCount - 1)
      flushPostInitQueue()
    }
    if (reservesInit) {
      pendingInitCount++
    }

    void handleSingleObject(reqObj, useContentLength, false)
      .then((response) => {
        if (response) {
          if (reservesInit) {
            initHandedOffToWrite = true
            writeFrame(response, useContentLength, releaseInit)
          } else {
            writeFrame(response, useContentLength)
          }
        } else if (reservesInit) {
          releaseInit()
        }
      })
      .catch((error) => {
        console.error(
          'agy-memory-mcp error:',
          error instanceof Error ? error.message : String(error),
        )
      })
      .finally(() => {
        if (reservesInit && !initHandedOffToWrite) {
          releaseInit()
        }
        inFlight--
        if (stdinEnded && inFlight === 0) triggerEnd()
      })
  }

  const drainBuffer = (): void => {
    while (buffer.length > 0) {
      if (discardingContentBytes > 0) {
        if (buffer.length < discardingContentBytes) {
          discardingContentBytes -= buffer.length
          buffer = Buffer.alloc(0)
          break
        }
        buffer = buffer.subarray(discardingContentBytes)
        discardingContentBytes = 0
        continue
      }

      if (discardingOversizedLine) {
        const nl = buffer.indexOf(0x0a)
        if (nl === -1) {
          buffer = Buffer.alloc(0)
          break
        }
        buffer = buffer.subarray(nl + 1)
        discardingOversizedLine = false
        continue
      }

      let offset = 0
      while (offset < buffer.length && (buffer[offset] === 0x0a || buffer[offset] === 0x0d)) {
        offset++
      }
      if (offset > 0) {
        buffer = buffer.subarray(offset)
        if (buffer.length === 0) break
      }

      const headerProbe = buffer.subarray(0, 16).toString('latin1').toLowerCase()
      if (headerProbe.startsWith('content-length:') || headerProbe.startsWith('content-type:')) {
        const headerScan = buffer
          .subarray(0, Math.min(buffer.length, MAX_MCP_HEADER_BYTES))
          .toString('latin1')
        const sepMatch = /\r?\n\r?\n/.exec(headerScan)
        if (!sepMatch) {
          if (buffer.length >= MAX_MCP_HEADER_BYTES) {
            writeFrame(
              {
                jsonrpc: '2.0',
                id: null,
                error: { code: -32600, message: 'Invalid Request: header too large.' },
              },
              true,
            )
            buffer = Buffer.alloc(0)
          }
          break
        }
        const sepIdx = sepMatch.index
        const sepLen = sepMatch[0].length
        const headerText = headerScan.slice(0, sepIdx)
        const clMatches = [...headerText.matchAll(/^content-length:[ \t]*(\d+)[ \t]*\r?$/gim)]
        if (clMatches.length !== 1) {
          writeFrame(
            {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32600, message: 'Invalid Request: invalid Content-Length header.' },
            },
            true,
          )
          buffer = buffer.subarray(sepIdx + sepLen)
          continue
        }
        const contentLength = Number(clMatches[0]?.[1] ?? '')
        const bodyStart = sepIdx + sepLen
        if (
          !Number.isSafeInteger(contentLength) ||
          contentLength < 0 ||
          contentLength > maxFrameBytes
        ) {
          writeFrame(
            {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32600, message: 'Invalid Request: Content-Length out of bounds.' },
            },
            true,
          )
          if (Number.isSafeInteger(contentLength) && contentLength > 0) {
            const alreadyBuffered = buffer.length - bodyStart
            if (alreadyBuffered >= contentLength) {
              buffer = buffer.subarray(bodyStart + contentLength)
              continue
            }
            discardingContentBytes = contentLength - alreadyBuffered
          }
          buffer = Buffer.alloc(0)
          break
        }
        if (buffer.length < bodyStart + contentLength) {
          break
        }
        const bodyText = buffer.subarray(bodyStart, bodyStart + contentLength).toString('utf8')
        buffer = buffer.subarray(bodyStart + contentLength)
        dispatchRawJson(bodyText, true)
        continue
      }

      const newlineIdx = buffer.indexOf(0x0a)
      if (newlineIdx === -1) {
        const pendingLen =
          buffer.length > 0 && buffer[buffer.length - 1] === 0x0d
            ? buffer.length - 1
            : buffer.length
        if (pendingLen > maxFrameBytes) {
          writeFrame(
            {
              jsonrpc: '2.0',
              id: null,
              error: {
                code: -32600,
                message: 'Invalid Request: NDJSON message exceeds maximum allowed size.',
              },
            },
            false,
          )
          discardingOversizedLine = true
          buffer = Buffer.alloc(0)
        }
        break
      }

      const lineLen =
        newlineIdx > 0 && buffer[newlineIdx - 1] === 0x0d ? newlineIdx - 1 : newlineIdx
      if (lineLen > maxFrameBytes) {
        writeFrame(
          {
            jsonrpc: '2.0',
            id: null,
            error: {
              code: -32600,
              message: 'Invalid Request: NDJSON message exceeds maximum allowed size.',
            },
          },
          false,
        )
        buffer =
          newlineIdx + 1 >= buffer.length
            ? Buffer.alloc(0)
            : Buffer.from(buffer.subarray(newlineIdx + 1))
        continue
      }

      const lineBuf = buffer.subarray(0, newlineIdx)
      buffer = buffer.subarray(newlineIdx + 1)
      const line = lineBuf.toString('utf8').trim()
      if (line.length > 0) {
        dispatchRawJson(line, false)
      }
    }
  }

  input.on('data', (chunk: Buffer | string) => {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
    buffer = buffer.length === 0 ? buf : Buffer.concat([buffer, buf])
    drainBuffer()
  })

  const handleInputClosed = (flushTrailing: boolean): void => {
    if (stdinEnded) return
    const wasDiscarding = discardingOversizedLine || discardingContentBytes > 0
    discardingOversizedLine = false
    discardingContentBytes = 0
    const remaining = flushTrailing && !wasDiscarding ? buffer.toString('utf8').trim() : ''
    buffer = Buffer.alloc(0)
    stdinEnded = true
    if (flushTrailing && remaining.length > 0) {
      const lowerRem = remaining.toLowerCase()
      if (!lowerRem.startsWith('content-length:') && !lowerRem.startsWith('content-type:')) {
        dispatchRawJson(remaining, false)
      }
    }
    settleAllPendingRoots()
    if (inFlight === 0) {
      triggerEnd()
    }
  }

  input.on('end', () => handleInputClosed(true))
  input.on('close', () => handleInputClosed(false))
  input.on('error', () => handleInputClosed(false))
}

function parseServerCliArgs(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): { ok: true; help: boolean; schemaCompat: SchemaCompatMode } | { ok: false; error: string } {
  let schemaCompat: SchemaCompatMode | null = null
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg) continue
    if (arg === '-h' || arg === '--help') {
      return { ok: true, help: true, schemaCompat: 'standard' }
    }
    if (arg === '--schema-compat') {
      const next = argv[i + 1]
      const parsed = parseSchemaCompatMode(next)
      if (!parsed) {
        return { ok: false, error: 'Invalid --schema-compat value (expected: standard | minimal).' }
      }
      schemaCompat = parsed
      i++
      continue
    }
    if (arg.startsWith('--schema-compat=')) {
      const parsed = parseSchemaCompatMode(arg.slice('--schema-compat='.length))
      if (!parsed) {
        return { ok: false, error: 'Invalid --schema-compat value (expected: standard | minimal).' }
      }
      schemaCompat = parsed
      continue
    }
    return { ok: false, error: `Unknown argument: ${arg}` }
  }
  const envCompatRaw = env.AGY_MEMORY_SCHEMA_COMPAT
  if (!schemaCompat && envCompatRaw) {
    const parsedEnv = parseSchemaCompatMode(envCompatRaw)
    if (!parsedEnv) {
      return {
        ok: false,
        error: 'Invalid AGY_MEMORY_SCHEMA_COMPAT value (expected: standard | minimal).',
      }
    }
    schemaCompat = parsedEnv
  }
  return { ok: true, help: false, schemaCompat: schemaCompat ?? 'standard' }
}

if (isDirectCliInvocation(import.meta.url)) {
  const cliArgs = parseServerCliArgs(process.argv.slice(2), process.env)
  if (!cliArgs.ok) {
    process.stderr.write(`Error: ${cliArgs.error}\n`)
    process.exitCode = 1
  } else if (cliArgs.help) {
    process.stdout.write(
      'Usage: memory-mcp-server [--schema-compat standard|minimal] [-h|--help]\n',
    )
  } else {
    let flushing = false
    let failsafe: ReturnType<typeof setTimeout> | undefined
    const exitImmediately = (): void => {
      if (failsafe) clearTimeout(failsafe)
      process.exit(0)
    }
    const flushAndExit = (): void => {
      if (flushing) return
      flushing = true
      failsafe = setTimeout(exitImmediately, 5_000)
      if (typeof failsafe.unref === 'function') {
        failsafe.unref()
      }
      try {
        process.stdout.end(exitImmediately)
      } catch {
        exitImmediately()
      }
    }

    process.stdout.on('error', (err: NodeJS.ErrnoException) => {
      if (
        flushing ||
        err.code === 'EPIPE' ||
        err.code === 'EOF' ||
        err.code === 'ECONNRESET' ||
        err.code === 'ERR_STREAM_DESTROYED' ||
        err.code === 'ERR_STREAM_WRITE_AFTER_END'
      ) {
        exitImmediately()
      }
    })
    process.on('SIGINT', exitImmediately)
    process.on('SIGTERM', exitImmediately)
    if (process.platform === 'win32') {
      process.on('SIGBREAK', exitImmediately)
    }

    runMcpStdioServer(process.stdin, process.stdout, {
      context: { schemaCompat: cliArgs.schemaCompat },
      onEnd: flushAndExit,
    })
  }
}
