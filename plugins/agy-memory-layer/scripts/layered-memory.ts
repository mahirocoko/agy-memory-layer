#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import * as path from 'node:path'
import {
  committedMemoryPathExists,
  listCommittedMemoryFiles,
  readCommittedMemoryFile,
} from './memory-repository.ts'
import {
  childIndexDescription,
  type DirectoryIndexPointer,
  projectedDirectoryIndexes,
} from './memory-retrieval.ts'
import {
  FIXED_SHARED_OWNER,
  inspectSharedSource,
  isSharedOwnerPath,
  mergeCommunicationDocuments,
  resolveEffectiveSharedMemorySettings,
  type SharedMemorySettings,
} from './shared-memory.ts'

export type MemoryLayoutMode = 'empty' | 'legacy' | 'layered' | 'conflict'

export type MemoryDocument = {
  relativePath: string
  name?: string
  description: string
  body: string
  readOnly: boolean
  scope: 'global' | 'project'
  tier: 'system' | 'reference'
}

export type MemoryProjection = {
  mode: MemoryLayoutMode
  revision: string | null
  projectSlug: string
  coreDocuments?: MemoryDocument[]
  globalSystem: MemoryDocument[]
  projectSystem: MemoryDocument[]
  external: MemoryDocument[]
  discoveryDirectories?: DirectoryIndexPointer[]
  directoriesTruncated?: boolean
  diagnostics: string[]
  nativeDiagnostics?: string[]
  sharedDiagnostics?: string[]
  legacyPaths: string[]
  layeredPaths: string[]
  sharedSource?: {
    sourceRoot: string
    pinnedSha: string
    sharedOwner: string
  } | null
}

export type ParsedMemoryDocument = {
  name?: string
  description: string
  body: string
  readOnly: boolean
  diagnostics: string[]
}

export const LEGACY_GLOBAL_MEMORY_PATHS = ['global/human.md', 'global/persona.md'] as const

export const legacyProjectMemoryPaths = (projectSlug: string): string[] => [
  `projects/${projectSlug}/project.md`,
  `projects/${projectSlug}/rules.md`,
]

const FRONTMATTER_KEYS = new Set(['name', 'description', 'read_only'])
const EXTERNAL_INDEX_MAX_ENTRIES = 12
const EXTERNAL_INDEX_MAX_CHARS = 1_200

const isDirectoryIndexFile = (relativePath: string): boolean =>
  relativePath === 'index.md' || relativePath.endsWith('/index.md')

const stripSimpleQuotes = (value: string): string => {
  if (
    value.length >= 2 &&
    ((value.startsWith("'") && value.endsWith("'")) ||
      (value.startsWith('"') && value.endsWith('"')))
  ) {
    return value.slice(1, -1)
  }
  return value
}

export const parseMemoryDocument = (
  content: string,
  relativePath: string,
  options: { requireDescription?: boolean; legacyDescription?: string } = {},
): ParsedMemoryDocument => {
  const normalizedContent = content.replace(/\r\n?/g, '\n')
  const diagnostics: string[] = []
  if (!normalizedContent.startsWith('---\n')) {
    if (options.requireDescription) {
      diagnostics.push(`${relativePath}: missing required description frontmatter.`)
    }
    return {
      description: options.legacyDescription || '',
      body: options.requireDescription ? '' : normalizedContent.trim(),
      readOnly: false,
      diagnostics,
    }
  }

  const closingMatch = /\n---(?:\n|$)/.exec(normalizedContent.slice(4))
  if (!closingMatch) {
    diagnostics.push(`${relativePath}: frontmatter is not closed.`)
    return { description: '', body: '', readOnly: false, diagnostics }
  }

  const closingIndex = 4 + closingMatch.index
  const values = new Map<string, string>()
  const frontmatter = normalizedContent.slice(4, closingIndex)
  for (const line of frontmatter.split('\n')) {
    if (!line.trim()) continue
    if (/^\s/.test(line)) {
      diagnostics.push(`${relativePath}: multiline frontmatter is not supported.`)
      continue
    }
    const separator = line.indexOf(':')
    if (separator <= 0) {
      diagnostics.push(`${relativePath}: malformed frontmatter line "${line}".`)
      continue
    }
    const key = line.slice(0, separator).trim()
    const value = stripSimpleQuotes(line.slice(separator + 1).trim())
    if (!FRONTMATTER_KEYS.has(key)) {
      diagnostics.push(`${relativePath}: unknown frontmatter key "${key}".`)
      continue
    }
    if (values.has(key)) {
      diagnostics.push(`${relativePath}: duplicate frontmatter key "${key}".`)
      continue
    }
    values.set(key, value)
  }

  const name = values.get('name')
  const description = values.get('description') || ''
  if (options.requireDescription && !description) {
    diagnostics.push(`${relativePath}: description must not be empty.`)
  }
  const readOnlyValue = values.get('read_only')
  if (readOnlyValue !== undefined && readOnlyValue !== 'true' && readOnlyValue !== 'false') {
    diagnostics.push(`${relativePath}: read_only must be true or false.`)
  }

  return {
    ...(name ? { name } : {}),
    description,
    body:
      diagnostics.length > 0
        ? ''
        : normalizedContent.slice(closingIndex + closingMatch[0].length).trim(),
    readOnly: readOnlyValue === 'true',
    diagnostics,
  }
}

const getCommittedRevision = (memoryRoot: string): string | null => {
  try {
    return execFileSync('git', ['-C', memoryRoot, 'rev-parse', '--verify', 'HEAD'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return null
  }
}

const committedMarkdownFiles = (memoryRoot: string, directory: string): string[] =>
  listCommittedMemoryFiles(memoryRoot, directory).filter((file) => file.endsWith('.md'))

const allLegacyActivePaths = (memoryRoot: string): string[] =>
  [
    ...listCommittedMemoryFiles(memoryRoot, 'global'),
    ...listCommittedMemoryFiles(memoryRoot, 'projects'),
  ]
    .filter(
      (relativePath) =>
        relativePath === 'global/human.md' ||
        relativePath === 'global/persona.md' ||
        /^projects\/[^/]+\/(project|rules)\.md$/.test(relativePath),
    )
    .sort()

const allLayeredSystemPaths = (memoryRoot: string): string[] =>
  [
    ...committedMarkdownFiles(memoryRoot, 'system').filter(
      (relativePath) => !isDirectoryIndexFile(relativePath),
    ),
    ...committedMarkdownFiles(memoryRoot, 'projects').filter(
      (relativePath) =>
        /^projects\/[^/]+\/system\/.+\.md$/.test(relativePath) &&
        !isDirectoryIndexFile(relativePath),
    ),
  ].sort()

const readLayeredDocuments = (
  memoryRoot: string,
  files: string[],
  scope: 'global' | 'project',
  tier: 'system' | 'reference',
  diagnostics: string[],
): MemoryDocument[] => {
  const documents: MemoryDocument[] = []
  for (const relativePath of [...new Set(files)].sort()) {
    if (isDirectoryIndexFile(relativePath)) continue
    const content = readCommittedMemoryFile(memoryRoot, relativePath)
    if (content === null) continue
    const parsed = parseMemoryDocument(content, relativePath, { requireDescription: true })
    diagnostics.push(...parsed.diagnostics)
    if (parsed.diagnostics.length > 0) continue
    documents.push({
      relativePath,
      ...(parsed.name ? { name: parsed.name } : {}),
      description: parsed.description,
      body: parsed.body,
      readOnly: parsed.readOnly,
      scope,
      tier,
    })
  }
  return documents
}

const readProcedureDocuments = (
  memoryRoot: string,
  files: string[],
  diagnostics: string[],
): MemoryDocument[] => {
  const documents: MemoryDocument[] = []
  for (const relativePath of [...new Set(files)].sort()) {
    if (isDirectoryIndexFile(relativePath)) continue
    const content = readCommittedMemoryFile(memoryRoot, relativePath)
    if (content === null) continue
    const fallbackDescription = childIndexDescription(content) || 'Reusable operational procedure.'
    const parsed = parseMemoryDocument(content, relativePath, {
      legacyDescription: fallbackDescription,
    })
    diagnostics.push(...parsed.diagnostics)
    if (parsed.diagnostics.length > 0) continue
    documents.push({
      relativePath,
      ...(parsed.name ? { name: parsed.name } : {}),
      description: parsed.description || fallbackDescription,
      body: parsed.body,
      readOnly: parsed.readOnly,
      scope: 'global',
      tier: 'reference',
    })
  }
  return documents
}

const readRootCoreDocuments = (memoryRoot: string, diagnostics: string[]): MemoryDocument[] => {
  const documents: MemoryDocument[] = []
  for (const relativePath of ['Core.md', 'index.md'] as const) {
    const content = readCommittedMemoryFile(memoryRoot, relativePath)
    if (content === null) continue
    const parsed = parseMemoryDocument(content, relativePath, {
      legacyDescription:
        relativePath === 'Core.md'
          ? 'Concise companion identity, preferences, and core principles.'
          : 'Top-level memory map and deferred navigation cues.',
    })
    diagnostics.push(...parsed.diagnostics)
    if (parsed.diagnostics.length > 0) continue
    documents.push({
      relativePath,
      ...(parsed.name ? { name: parsed.name } : {}),
      description: parsed.description,
      body: parsed.body,
      readOnly: parsed.readOnly,
      scope: 'global',
      tier: 'system',
    })
  }
  return documents
}

const legacyDescription = (relativePath: string): string => {
  if (relativePath === 'global/human.md') return 'Global user profile and preferences.'
  if (relativePath === 'global/persona.md') return 'Persistent agent identity and behavior.'
  if (relativePath.endsWith('/project.md')) return 'Project architecture and domain context.'
  return 'Project-specific rules and conventions.'
}

const readLegacyDocuments = (
  memoryRoot: string,
  files: string[],
  projectSlug: string,
): { globalSystem: MemoryDocument[]; projectSystem: MemoryDocument[] } => {
  const documents = files.flatMap((relativePath): MemoryDocument[] => {
    const content = readCommittedMemoryFile(memoryRoot, relativePath)
    if (content === null) return []
    const parsed = parseMemoryDocument(content, relativePath, {
      legacyDescription: legacyDescription(relativePath),
    })
    return [
      {
        relativePath,
        description: parsed.description,
        body: parsed.body,
        readOnly: false,
        scope: relativePath.startsWith('global/') ? 'global' : 'project',
        tier: 'system',
      },
    ]
  })

  return {
    globalSystem: documents.filter((document) => document.scope === 'global'),
    projectSystem: documents.filter(
      (document) =>
        document.scope === 'project' &&
        document.relativePath.startsWith(`projects/${projectSlug}/`),
    ),
  }
}

export const inspectCommittedMemoryProjection = (
  memoryRoot: string,
  projectSlug: string,
  sharedSettings?: SharedMemorySettings,
): MemoryProjection => {
  const nativeDiagnostics: string[] = []
  const sharedDiagnostics: string[] = []
  const globalSystemPaths = committedMarkdownFiles(memoryRoot, 'system').filter(
    (relativePath) => !isDirectoryIndexFile(relativePath),
  )
  const projectSystemPaths = committedMarkdownFiles(
    memoryRoot,
    `projects/${projectSlug}/system`,
  ).filter((relativePath) => !isDirectoryIndexFile(relativePath))
  const globalReferencePaths = committedMarkdownFiles(memoryRoot, 'reference').filter(
    (relativePath) => !isDirectoryIndexFile(relativePath),
  )
  const projectReferencePaths = committedMarkdownFiles(
    memoryRoot,
    `projects/${projectSlug}/reference`,
  ).filter((relativePath) => !isDirectoryIndexFile(relativePath))
  const procedurePaths = committedMarkdownFiles(memoryRoot, 'procedures').filter(
    (relativePath) => !isDirectoryIndexFile(relativePath),
  )
  const hasRootCore = committedMemoryPathExists(memoryRoot, 'Core.md')
  const hasRootIndex = committedMemoryPathExists(memoryRoot, 'index.md')
  const layeredPaths = allLayeredSystemPaths(memoryRoot)
  const hasAnyLayered = layeredPaths.length > 0 || hasRootCore || hasRootIndex
  const allLegacyPaths = [...LEGACY_GLOBAL_MEMORY_PATHS, ...legacyProjectMemoryPaths(projectSlug)]
  const selectedLegacyPaths = allLegacyPaths.filter((relativePath) =>
    committedMemoryPathExists(memoryRoot, relativePath),
  )
  const legacyPaths = allLegacyActivePaths(memoryRoot)

  if (hasAnyLayered && legacyPaths.length > 0) {
    nativeDiagnostics.push(
      `Layered and legacy active memory overlap for ${projectSlug}; no active body was projected.`,
    )
    return {
      mode: 'conflict',
      revision: getCommittedRevision(memoryRoot),
      projectSlug,
      globalSystem: [],
      projectSystem: [],
      external: [],
      diagnostics: [...nativeDiagnostics],
      nativeDiagnostics,
      sharedDiagnostics,
      legacyPaths,
      layeredPaths,
      sharedSource: null,
    }
  }

  let mode: MemoryLayoutMode = 'empty'
  let coreDocuments: MemoryDocument[] = []
  let globalSystem: MemoryDocument[] = []
  let projectSystem: MemoryDocument[] = []
  let external: MemoryDocument[] = []
  let discoveryDirectories: DirectoryIndexPointer[] = []
  let directoriesTruncated: true | undefined

  if (hasAnyLayered) {
    mode = 'layered'
    coreDocuments = readRootCoreDocuments(memoryRoot, nativeDiagnostics)
    globalSystem = readLayeredDocuments(
      memoryRoot,
      globalSystemPaths,
      'global',
      'system',
      nativeDiagnostics,
    )
    projectSystem = readLayeredDocuments(
      memoryRoot,
      projectSystemPaths,
      'project',
      'system',
      nativeDiagnostics,
    )
    external = [
      ...readLayeredDocuments(
        memoryRoot,
        globalReferencePaths,
        'global',
        'reference',
        nativeDiagnostics,
      ),
      ...readLayeredDocuments(
        memoryRoot,
        projectReferencePaths,
        'project',
        'reference',
        nativeDiagnostics,
      ),
      ...readProcedureDocuments(memoryRoot, procedurePaths, nativeDiagnostics),
    ].sort((left, right) => left.relativePath.localeCompare(right.relativePath))
    const indexed = projectedDirectoryIndexes(committedMarkdownFiles(memoryRoot, ''), projectSlug)
    discoveryDirectories = indexed.directories
    directoriesTruncated = indexed.directoriesTruncated
  } else if (legacyPaths.length > 0) {
    mode = 'legacy'
    const legacy = readLegacyDocuments(memoryRoot, selectedLegacyPaths, projectSlug)
    globalSystem = legacy.globalSystem
    projectSystem = legacy.projectSystem
  }

  const settings = resolveEffectiveSharedMemorySettings(sharedSettings, memoryRoot)
  let sharedSource: MemoryProjection['sharedSource'] = null

  if (settings.enabled) {
    const inspection = inspectSharedSource(settings, memoryRoot)
    if (!inspection.valid) {
      sharedDiagnostics.push(...inspection.diagnostics)
    } else if (inspection.document && inspection.pinnedSha && inspection.sourceRoot) {
      sharedSource = {
        sourceRoot: inspection.sourceRoot,
        pinnedSha: inspection.pinnedSha,
        sharedOwner: FIXED_SHARED_OWNER,
      }
      const nativeDocIndex = globalSystem.findIndex((d) => isSharedOwnerPath(d.relativePath))
      const nativeDoc = nativeDocIndex !== -1 ? globalSystem[nativeDocIndex] : null
      const { mergedDoc, diagnostics: mergeDiags } = mergeCommunicationDocuments(
        inspection.document,
        nativeDoc,
        inspection,
      )
      sharedDiagnostics.push(...mergeDiags)

      if (nativeDocIndex !== -1) {
        globalSystem = globalSystem.map((d, idx) => (idx === nativeDocIndex ? mergedDoc : d))
      } else {
        globalSystem.push(mergedDoc)
      }

      if (mode === 'empty') {
        mode = 'layered'
      }
    }
  }

  return {
    mode,
    revision: getCommittedRevision(memoryRoot),
    projectSlug,
    ...(coreDocuments.length > 0 ? { coreDocuments } : {}),
    globalSystem,
    projectSystem,
    external,
    ...(discoveryDirectories.length > 0 ? { discoveryDirectories } : {}),
    ...(directoriesTruncated ? { directoriesTruncated } : {}),
    diagnostics: [...nativeDiagnostics, ...sharedDiagnostics],
    nativeDiagnostics,
    sharedDiagnostics,
    legacyPaths,
    layeredPaths,
    sharedSource,
  }
}

const renderLayeredSystemSection = (document: MemoryDocument): string =>
  `### ${document.relativePath}\n_${document.description}_\n${document.body}\n\n`

const renderReferenceIndexSection = (memoryRoot: string, external: MemoryDocument[]): string => {
  const visible: MemoryDocument[] = []
  let renderedChars = 0
  for (const document of external) {
    const line = `- ${document.relativePath} — ${document.description}`
    if (
      visible.length >= EXTERNAL_INDEX_MAX_ENTRIES ||
      renderedChars + line.length > EXTERNAL_INDEX_MAX_CHARS
    ) {
      break
    }
    visible.push(document)
    renderedChars += line.length
  }
  let section = `### 📚 On-Demand Memory\nMemory root: ${path.resolve(memoryRoot)}\nRead a listed file only when its description matches the current task.\n${visible.map((document) => `- ${document.relativePath} — ${document.description}`).join('\n')}\n`
  const omitted = external.length - visible.length
  if (omitted > 0) {
    section += `- … ${omitted} additional reference file(s) omitted from the bounded index\n`
  }
  return `${section}\n`
}

export const renderCommittedMemorySections = (
  memoryRoot: string,
  projection: MemoryProjection,
): string[] => {
  if (projection.mode === 'conflict') {
    return [
      `### ⚠️ Layered Memory Conflict\n${projection.diagnostics.join('\n')}\nResolve the committed layout through the migration or rollback workflow before relying on active memory.\n\n`,
    ]
  }

  if (projection.mode === 'legacy') {
    const byPath = new Map(
      [...projection.globalSystem, ...projection.projectSystem].map((document) => [
        document.relativePath,
        document,
      ]),
    )
    const sections: string[] = []
    const human = byPath.get('global/human.md')
    if (human?.body) {
      sections.push(`### 👤 User Profile & Preferences (global/human.md)\n${human.body}\n\n`)
    }
    const persona = byPath.get('global/persona.md')
    if (persona?.body) {
      sections.push(`### 🤖 Agent Persona (global/persona.md)\n${persona.body}\n\n`)
    }
    const project = byPath.get(`projects/${projection.projectSlug}/project.md`)
    if (project?.body) {
      sections.push(
        `### 📁 Project Context (${projection.projectSlug}/project.md)\n${project.body}\n\n`,
      )
    }
    const rules = byPath.get(`projects/${projection.projectSlug}/rules.md`)
    if (rules?.body) {
      sections.push(`### 📋 Project Rules (${projection.projectSlug}/rules.md)\n${rules.body}\n\n`)
    }
    return sections
  }

  const sections: string[] = []
  for (const coreDoc of projection.coreDocuments ?? []) {
    if (!coreDoc.body.trim()) continue
    const heading =
      coreDoc.relativePath === 'Core.md'
        ? `### 🧠 Core Memory (Core.md)`
        : `### 🗺️ Memory Index (index.md)`
    sections.push(`${heading}\n${coreDoc.body}\n\n`)
  }
  const persona = projection.globalSystem.find(
    (document) => document.relativePath === 'system/persona.md',
  )
  if (persona) {
    sections.push(`### 🤖 Agent Identity (${persona.relativePath})\n${persona.body}\n\n`)
  }
  for (const document of projection.globalSystem.filter(
    (candidate) => candidate.relativePath !== 'system/persona.md',
  )) {
    sections.push(renderLayeredSystemSection(document))
  }
  for (const document of projection.projectSystem) {
    sections.push(renderLayeredSystemSection(document))
  }
  if (projection.external.length > 0) {
    sections.push(renderReferenceIndexSection(memoryRoot, projection.external))
  }
  if (projection.discoveryDirectories && projection.discoveryDirectories.length > 0) {
    const dirLines = projection.discoveryDirectories
      .map((dir) => `- ${dir.path} (${dir.index})`)
      .join('\n')
    const truncatedNotice = projection.directoriesTruncated
      ? '\n- … additional indexed directories omitted from the bounded list'
      : ''
    sections.push(
      `### 📂 Indexed Memory Directories\nRead \`<dir>/index.md\` via \`agent_memory_read\` when navigating nested topics:\n${dirLines}${truncatedNotice}\n\n`,
    )
  }
  if (projection.diagnostics.length > 0) {
    const sharedSet = new Set(projection.sharedDiagnostics ?? [])
    const nativeDiags =
      projection.nativeDiagnostics !== undefined
        ? projection.nativeDiagnostics
        : projection.diagnostics.filter((diagnostic) => !sharedSet.has(diagnostic))
    const extraNonShared = projection.diagnostics.filter((diagnostic) => !sharedSet.has(diagnostic))
    const hasSharedMalformedFrontmatter = (projection.sharedDiagnostics ?? []).some((diagnostic) =>
      diagnostic.includes('has malformed document frontmatter:'),
    )
    const hasMalformedCommittedFiles =
      nativeDiags.length > 0 || extraNonShared.length > 0 || hasSharedMalformedFrontmatter
    const malformedFooter = hasMalformedCommittedFiles
      ? '\nMalformed committed files were excluded from active memory.'
      : ''
    sections.push(
      `### ⚠️ Layered Memory Diagnostics\n${projection.diagnostics.join('\n')}${malformedFooter}\n\n`,
    )
  }
  return sections
}

export const renderCommittedMemoryProjection = (
  memoryRoot: string,
  projection: MemoryProjection,
): string => renderCommittedMemorySections(memoryRoot, projection).join('')
