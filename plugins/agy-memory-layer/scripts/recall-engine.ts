#!/usr/bin/env node

/**
 * Hybrid Semantic Recall Engine for agy-memory-layer
 * Combines BM25 Keyword Search + Subword N-Gram Vector Cosine Similarity
 * Pure Node.js implementation with zero external runtime dependencies.
 *
 * Uses bounded chunked file streaming so multi-hundred-MB transcript corpora
 * search in bounded memory without loading full files or ephemeral noise.
 */

import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

export type RecallSearchMode = 'hybrid' | 'semantic' | 'keyword'

export type RecallSearchOptions = {
  mode?: RecallSearchMode
  limit?: number
  workspace?: string | null
  bm25Weight?: number
  vectorWeight?: number
  excludeConversationIds?: string[]
}

export type RecallHit = {
  convId: string
  shortId: string
  mtime: Date
  score: number
  bm25Score: number
  vectorScore: number
  matchedKeywords: string[]
  snippet: string
  firstPrompt: string
  stepCount: number
}

export type ConversationDoc = {
  id: string
  shortId: string
  mtime: Date
  text: string
  firstPrompt: string
  stepCount: number
}

export type BM25Stats = {
  docLengths: Map<string, number>
  avgDocLength: number
  docCount: number
  docFrequencies: Map<string, number>
}

export type VectorProfile = Map<string, number>

type DiscoveredConversationFile = {
  id: string
  shortId: string
  logPath: string
  mtime: Date
}

type ScannedRecallCandidate = {
  id: string
  shortId: string
  mtime: Date
  firstPrompt: string
  stepCount: number
  docLength: number
  queryTermFreqs: Map<string, number>
  vectorScore: number
  snippet: string
}

const STREAM_CHUNK_BYTES = 64 * 1024
const MAX_TRANSCRIPT_LINE_BYTES = 256 * 1024
const MAX_CONVERSATION_STEP_CHARS = 8_000
const MAX_GENERIC_STEP_CHARS = 1_500
const MAX_GENERIC_DOC_CHARS = 16_000
const MAX_DOC_TEXT_CHARS = 64_000
const VECTOR_SAMPLE_HALF_CHARS = 4_000

const IGNORED_STEP_TYPES = new Set(['EPHEMERAL_MESSAGE', 'SYSTEM_MESSAGE', 'CHECKPOINT'])

export function resolveBrainDirs(homeDir?: string): string[] {
  const explicitHome = homeDir !== undefined
  const home = homeDir ?? (process.env.HOME || os.homedir())
  const candidates: string[] = []

  const envBrainDir = explicitHome ? undefined : process.env.AGY_BRAIN_DIR?.trim()
  if (envBrainDir) {
    candidates.push(envBrainDir)
  }

  if (home) {
    candidates.push(path.join(home, '.gemini', 'antigravity-cli', 'brain'))
  }

  const cliDataDir = explicitHome ? undefined : process.env.ANTIGRAVITY_CLI_DATA_DIR?.trim()
  if (cliDataDir) {
    candidates.push(path.join(cliDataDir, 'brain'))
  }

  if (home) {
    const t3ProvidersDir = path.join(home, '.t3', 'userdata', 'providers', 'antigravity')
    try {
      if (fs.existsSync(t3ProvidersDir)) {
        const profiles = fs.readdirSync(t3ProvidersDir, { withFileTypes: true })
        for (const profile of profiles) {
          if (!profile.isDirectory() || profile.name.startsWith('.')) continue
          candidates.push(path.join(t3ProvidersDir, profile.name, 'antigravity-acp', 'brain'))
        }
      }
    } catch {
      // Ignore unreadable T3 userdata directory
    }
  }

  const uniqueDirs: string[] = []
  const seen = new Set<string>()
  for (const dir of candidates) {
    const resolved = path.resolve(dir)
    if (seen.has(resolved)) continue
    seen.add(resolved)
    try {
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        uniqueDirs.push(resolved)
      }
    } catch {
      // Ignore missing or inaccessible directory
    }
  }
  return uniqueDirs
}

function discoverConversationFiles(
  excludeSet?: Set<string>,
  homeDir?: string,
): DiscoveredConversationFile[] {
  const brainDirs = resolveBrainDirs(homeDir)
  const byId = new Map<string, DiscoveredConversationFile>()

  for (const brainDir of brainDirs) {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(brainDir, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const convId = entry.name
      if (excludeSet?.has(convId)) continue

      const logPath = path.join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl')
      try {
        const stat = fs.statSync(logPath)
        if (!stat.isFile() || stat.size === 0) continue
        const existing = byId.get(convId)
        if (!existing || stat.mtime.getTime() > existing.mtime.getTime()) {
          byId.set(convId, {
            id: convId,
            shortId: convId.slice(0, 8),
            logPath,
            mtime: stat.mtime,
          })
        }
      } catch {
        // Skip absent or unreadable transcript files
      }
    }
  }

  return Array.from(byId.values())
}

function isIgnoredRawJsonLine(lineBuf: Buffer): boolean {
  const header = lineBuf.length > 256 ? lineBuf.subarray(0, 256) : lineBuf
  return (
    header.includes('"type":"EPHEMERAL_MESSAGE"') ||
    header.includes('"type": "EPHEMERAL_MESSAGE"') ||
    header.includes('"type":"SYSTEM_MESSAGE"') ||
    header.includes('"type": "SYSTEM_MESSAGE"') ||
    header.includes('"type":"CHECKPOINT"') ||
    header.includes('"type": "CHECKPOINT"')
  )
}

function stripInjectedUserWrappers(rawContent: string): string {
  return rawContent
    .replace(/<t3_code_instructions>[\s\S]*?<\/t3_code_instructions>/gi, ' ')
    .replace(/<runtime_info>[\s\S]*?<\/runtime_info>/gi, ' ')
}

function safeSliceStart(text: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (text.length <= maxChars) return text
  let end = maxChars
  const last = text.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) {
    end -= 1
  }
  return text.slice(0, end)
}

function safeSliceEnd(text: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (text.length <= maxChars) return text
  let start = text.length - maxChars
  const first = text.charCodeAt(start)
  if (first >= 0xdc00 && first <= 0xdfff) {
    start += 1
  }
  return text.slice(start)
}

function extractFirstPrompt(rawContent: string): string {
  let text = stripInjectedUserWrappers(rawContent)
  for (let depth = 0; depth < 3; depth++) {
    const requestMatch = /<(USER_REQUEST|user_request)>([\s\S]*?)<\/\1>/.exec(text)
    if (requestMatch?.[2] === undefined) break
    text = stripInjectedUserWrappers(requestMatch[2])
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, 140)
}

function streamTranscriptSteps(
  logPath: string,
  onStep: (stepType: string, rawContent: string) => void,
): number {
  let fd: number | null = null
  let stepCount = 0
  try {
    fd = fs.openSync(logPath, 'r')
    const readBuf = Buffer.allocUnsafe(STREAM_CHUNK_BYTES)
    let pendingChunks: Buffer[] = []
    let pendingBytes = 0
    let droppingOversizedLine = false

    const processCompleteLine = (lineBuf: Buffer): void => {
      const trimmedEnd =
        lineBuf.length > 0 && lineBuf[lineBuf.length - 1] === 0x0d
          ? lineBuf.subarray(0, lineBuf.length - 1)
          : lineBuf
      if (trimmedEnd.length === 0) return

      // Quick ASCII whitespace check for empty-only buffers
      let hasNonSpace = false
      for (let i = 0; i < trimmedEnd.length; i++) {
        const byte = trimmedEnd[i]
        if (byte !== 0x20 && byte !== 0x09) {
          hasNonSpace = true
          break
        }
      }
      if (!hasNonSpace) return

      stepCount++
      if (isIgnoredRawJsonLine(trimmedEnd)) {
        return
      }

      const rawLine = trimmedEnd.toString('utf8').trim()
      if (!rawLine) return

      try {
        const parsed = JSON.parse(rawLine) as { type?: unknown; content?: unknown }
        const stepType = typeof parsed.type === 'string' ? parsed.type : ''
        if (IGNORED_STEP_TYPES.has(stepType)) return
        if (typeof parsed.content !== 'string' || !parsed.content) return
        onStep(stepType, parsed.content)
      } catch {
        // Ignore malformed JSONL lines
      }
    }

    while (true) {
      const bytesRead = fs.readSync(fd, readBuf, 0, STREAM_CHUNK_BYTES, null)
      if (bytesRead <= 0) break

      let start = 0
      while (start < bytesRead) {
        const nlIdx = readBuf.indexOf(0x0a, start)
        if (nlIdx === -1 || nlIdx >= bytesRead) {
          const segLen = bytesRead - start
          if (!droppingOversizedLine) {
            if (pendingBytes + segLen > MAX_TRANSCRIPT_LINE_BYTES) {
              pendingChunks = []
              pendingBytes = 0
              droppingOversizedLine = true
            } else if (segLen > 0) {
              pendingChunks.push(Buffer.from(readBuf.subarray(start, bytesRead)))
              pendingBytes += segLen
            }
          }
          break
        }

        const segLen = nlIdx - start
        if (droppingOversizedLine) {
          stepCount++
          droppingOversizedLine = false
          pendingChunks = []
          pendingBytes = 0
        } else if (pendingBytes + segLen > MAX_TRANSCRIPT_LINE_BYTES) {
          stepCount++
          pendingChunks = []
          pendingBytes = 0
        } else if (pendingChunks.length === 0) {
          processCompleteLine(readBuf.subarray(start, nlIdx))
        } else {
          if (segLen > 0) {
            pendingChunks.push(Buffer.from(readBuf.subarray(start, nlIdx)))
          }
          const combined = Buffer.concat(pendingChunks)
          pendingChunks = []
          pendingBytes = 0
          processCompleteLine(combined)
        }

        start = nlIdx + 1
      }
    }

    if (droppingOversizedLine) {
      stepCount++
    } else if (pendingBytes > 0) {
      processCompleteLine(Buffer.concat(pendingChunks))
    }
  } catch {
    return 0
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // Ignore close errors
      }
    }
  }
  return stepCount
}

function normalizeStepText(
  stepType: string,
  rawContent: string,
  genericCharsRemaining: number,
): { text: string; genericConsumed: number } {
  const cleaned = stepType === 'USER_INPUT' ? stripInjectedUserWrappers(rawContent) : rawContent
  if (stepType === 'GENERIC') {
    if (genericCharsRemaining <= 0) {
      return { text: '', genericConsumed: 0 }
    }
    const allowed = Math.min(MAX_GENERIC_STEP_CHARS, genericCharsRemaining)
    const sliced = cleaned.length > allowed ? cleaned.slice(0, allowed) : cleaned
    return { text: sliced, genericConsumed: sliced.length }
  }
  const sliced =
    cleaned.length > MAX_CONVERSATION_STEP_CHARS
      ? cleaned.slice(0, MAX_CONVERSATION_STEP_CHARS)
      : cleaned
  return { text: sliced, genericConsumed: 0 }
}

// Subword N-gram Vectorizer (TF-IDF approximation with char 3-grams)
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\w\s\u0E00-\u0E7F]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2)
}

export function generateNGrams(word: string, n: number = 3): string[] {
  if (word.length <= n) return [word]
  const grams: string[] = []
  for (let i = 0; i <= word.length - n; i++) {
    grams.push(word.slice(i, i + n))
  }
  return grams
}

export function buildVectorProfile(text: string): VectorProfile {
  const words = tokenize(text)
  const vector: VectorProfile = new Map()

  for (const word of words) {
    const grams = generateNGrams(word, 3)
    for (const g of grams) {
      vector.set(g, (vector.get(g) || 0) + 1)
    }
    vector.set(`w_${word}`, (vector.get(`w_${word}`) || 0) + 2)
  }

  // Normalize L2 norm
  let sumSq = 0
  for (const val of vector.values()) {
    sumSq += val * val
  }
  const norm = Math.sqrt(sumSq) || 1
  for (const [key, val] of vector.entries()) {
    vector.set(key, val / norm)
  }

  return vector
}

export function cosineSimilarity(vA: VectorProfile, vB: VectorProfile): number {
  let dotProduct = 0
  for (const [key, valA] of vA.entries()) {
    const valB = vB.get(key)
    if (valB) {
      dotProduct += valA * valB
    }
  }
  return dotProduct
}

// BM25 Keyword Ranker
export function computeBM25(
  queryTokens: string[],
  docTokens: string[],
  docId: string,
  stats: BM25Stats,
): { score: number; matched: string[] } {
  const k1 = 1.5
  const b = 0.75
  const docLen = stats.docLengths.get(docId) || docTokens.length
  const avgLen = stats.avgDocLength || 1

  const termFreqs: Map<string, number> = new Map()
  for (const t of docTokens) {
    termFreqs.set(t, (termFreqs.get(t) || 0) + 1)
  }

  let totalScore = 0
  const matched: string[] = []

  for (const q of queryTokens) {
    const tf = termFreqs.get(q) || 0
    if (tf > 0) {
      matched.push(q)
      const df = stats.docFrequencies.get(q) || 1
      const idf = Math.log((stats.docCount - df + 0.5) / (df + 0.5) + 1)
      const num = tf * (k1 + 1)
      const den = tf + k1 * (1 - b + b * (docLen / avgLen))
      totalScore += idf * (num / den)
    }
  }

  return { score: totalScore, matched }
}

function accumulateQueryStepTokens(
  lowerStepText: string,
  queryTokenSet: Set<string>,
  queryTermFreqs: Map<string, number>,
): number {
  const tokenRegex = /[a-z0-9_\u0E00-\u0E7F]{2,}/g
  let count = 0
  let match = tokenRegex.exec(lowerStepText)
  while (match !== null) {
    count++
    const tok = match[0]
    if (queryTokenSet.has(tok)) {
      queryTermFreqs.set(tok, (queryTermFreqs.get(tok) || 0) + 1)
    }
    match = tokenRegex.exec(lowerStepText)
  }
  return count
}

export function scanAllConversations(): ConversationDoc[] {
  const files = discoverConversationFiles()
  const docs: ConversationDoc[] = []

  for (const file of files) {
    const textParts: string[] = []
    let docChars = 0
    let genericChars = 0
    let firstPrompt = 'Coding session'

    const stepCount = streamTranscriptSteps(file.logPath, (stepType, rawContent) => {
      if (stepType === 'USER_INPUT' && firstPrompt === 'Coding session') {
        const promptCandidate = extractFirstPrompt(rawContent)
        if (promptCandidate) {
          firstPrompt = promptCandidate
        }
      }

      if (docChars >= MAX_DOC_TEXT_CHARS) return

      const { text: stepText, genericConsumed } = normalizeStepText(
        stepType,
        rawContent,
        MAX_GENERIC_DOC_CHARS - genericChars,
      )
      genericChars += genericConsumed
      if (!stepText) return

      const remaining = MAX_DOC_TEXT_CHARS - docChars
      const bounded = stepText.length > remaining ? stepText.slice(0, remaining) : stepText
      textParts.push(bounded)
      docChars += bounded.length + 1
    })

    if (stepCount === 0) continue

    docs.push({
      id: file.id,
      shortId: file.shortId,
      mtime: file.mtime,
      text: textParts.join(' '),
      firstPrompt,
      stepCount,
    })
  }

  return docs
}

export async function searchRecall(
  query: string,
  options: RecallSearchOptions = {},
): Promise<RecallHit[]> {
  if (!query?.trim()) {
    throw new Error('Search query must not be empty.')
  }

  const mode: RecallSearchMode = options.mode || 'hybrid'
  const limit: number = options.limit || 5
  const queryTokens = tokenize(query)
  const queryTokenSet = new Set(queryTokens)
  const queryVector = mode === 'keyword' ? null : buildVectorProfile(query)
  const excludeSet = new Set(options.excludeConversationIds || [])
  const files = discoverConversationFiles(excludeSet)

  if (files.length === 0) return []

  const candidates: ScannedRecallCandidate[] = []
  const docFrequencies = new Map<string, number>()
  let totalTokens = 0

  for (const file of files) {
    const queryTermFreqs = new Map<string, number>()
    let docLength = 0
    let genericChars = 0
    let firstPrompt = 'Coding session'
    let hasPrompt = false
    let snippet: string | null = null
    let headSample = ''
    let tailSample = ''

    const stepCount = streamTranscriptSteps(file.logPath, (stepType, rawContent) => {
      if (stepType === 'USER_INPUT' && !hasPrompt) {
        const promptCandidate = extractFirstPrompt(rawContent)
        if (promptCandidate) {
          firstPrompt = promptCandidate
          hasPrompt = true
        }
      }

      const { text: stepText, genericConsumed } = normalizeStepText(
        stepType,
        rawContent,
        MAX_GENERIC_DOC_CHARS - genericChars,
      )
      genericChars += genericConsumed
      if (!stepText) return

      const lowerStep = stepText.toLowerCase()
      docLength += accumulateQueryStepTokens(lowerStep, queryTokenSet, queryTermFreqs)

      if (snippet === null) {
        for (const q of queryTokens) {
          const idx = lowerStep.indexOf(q)
          if (idx !== -1) {
            const start = Math.max(0, idx - 60)
            const end = Math.min(stepText.length, idx + 140)
            snippet = `...${stepText.slice(start, end).replace(/\s+/g, ' ').trim()}...`
            break
          }
        }
      }

      if (queryVector !== null) {
        if (headSample.length < VECTOR_SAMPLE_HALF_CHARS) {
          const spaceLeft = VECTOR_SAMPLE_HALF_CHARS - headSample.length
          const separator = headSample.length > 0 ? ' ' : ''
          if (stepText.length + separator.length <= spaceLeft) {
            headSample = `${headSample}${separator}${stepText}`
          } else {
            const headPartLen = Math.max(0, spaceLeft - separator.length)
            headSample = `${headSample}${separator}${safeSliceStart(stepText, headPartLen)}`
            const overflow = stepText.slice(headPartLen)
            tailSample = safeSliceEnd(`${tailSample} ${overflow}`, VECTOR_SAMPLE_HALF_CHARS)
          }
        } else {
          const combinedTail = tailSample ? `${tailSample} ${stepText}` : stepText
          tailSample = safeSliceEnd(combinedTail, VECTOR_SAMPLE_HALF_CHARS)
        }
      }
    })

    if (stepCount === 0 || (docLength === 0 && !hasPrompt)) continue

    totalTokens += docLength
    for (const tok of queryTermFreqs.keys()) {
      docFrequencies.set(tok, (docFrequencies.get(tok) || 0) + 1)
    }

    let vectorScore = 0
    if (queryVector !== null) {
      const sampleText = tailSample ? `${headSample} ${tailSample}` : headSample
      if (sampleText) {
        const docVector = buildVectorProfile(sampleText)
        vectorScore = cosineSimilarity(queryVector, docVector)
      }
    }

    candidates.push({
      id: file.id,
      shortId: file.shortId,
      mtime: file.mtime,
      firstPrompt,
      stepCount,
      docLength,
      queryTermFreqs,
      vectorScore,
      snippet: snippet ?? firstPrompt,
    })
  }

  if (candidates.length === 0) return []

  const docCount = candidates.length
  const avgDocLength = totalTokens / (docCount || 1)
  const k1 = 1.5
  const b = 0.75
  const results: RecallHit[] = []

  for (const candidate of candidates) {
    let bm25Raw = 0
    const matched: string[] = []
    for (const q of queryTokens) {
      const tf = candidate.queryTermFreqs.get(q) || 0
      if (tf > 0) {
        matched.push(q)
        const df = docFrequencies.get(q) || 1
        const idf = Math.log((docCount - df + 0.5) / (df + 0.5) + 1)
        const num = tf * (k1 + 1)
        const den = tf + k1 * (1 - b + b * (candidate.docLength / (avgDocLength || 1)))
        bm25Raw += idf * (num / den)
      }
    }
    const bm25Norm = Math.min(1.0, bm25Raw / 15.0)
    const vectorScore = candidate.vectorScore

    let finalScore = 0
    if (mode === 'keyword') {
      finalScore = bm25Norm
    } else if (mode === 'semantic') {
      finalScore = vectorScore
    } else {
      const wV = options.vectorWeight !== undefined ? options.vectorWeight : 0.6
      const wB = options.bm25Weight !== undefined ? options.bm25Weight : 0.4
      finalScore = vectorScore * wV + bm25Norm * wB
    }

    if (finalScore > 0.08 || matched.length > 0) {
      results.push({
        convId: candidate.id,
        shortId: candidate.shortId,
        mtime: candidate.mtime,
        score: parseFloat(finalScore.toFixed(3)),
        bm25Score: parseFloat(bm25Norm.toFixed(3)),
        vectorScore: parseFloat(vectorScore.toFixed(3)),
        matchedKeywords: matched,
        snippet: candidate.snippet,
        firstPrompt: candidate.firstPrompt,
        stepCount: candidate.stepCount,
      })
    }
  }

  results.sort((a, b) => b.score - a.score || b.mtime.getTime() - a.mtime.getTime())
  return results.slice(0, limit)
}

if (process.argv[1]?.endsWith('recall-engine.ts')) {
  const args = process.argv.slice(2)
  const cmd = args[0]

  if (cmd === 'list') {
    const conversations = scanAllConversations()
      .sort((a, b) => b.mtime.getTime() - a.mtime.getTime())
      .slice(0, 20)
    console.log(`\n🕘 Recent Antigravity Conversations (${conversations.length}):\n`)
    for (const conversation of conversations) {
      console.log(
        `- conv-${conversation.shortId} · ${conversation.mtime.toISOString()} · ${conversation.stepCount} steps`,
      )
      console.log(`  ${conversation.firstPrompt}`)
    }
  } else if (cmd) {
    const queryStart = cmd === 'search' || cmd === 'find' ? 1 : 0
    const excludeIds: string[] = []
    const queryParts: string[] = []
    for (let i = queryStart; i < args.length; i++) {
      if (args[i] === '--exclude' && args[i + 1]) {
        excludeIds.push(args[i + 1])
        i++
      } else if (!args[i].startsWith('--')) {
        queryParts.push(args[i])
      }
    }
    const envConvId = process.env.ANTIGRAVITY_CONVERSATION_ID || process.env.AGY_CONVERSATION_ID
    if (envConvId && !excludeIds.includes(envConvId)) {
      excludeIds.push(envConvId)
    }
    const query = queryParts.join(' ')
    if (!query) {
      console.error(
        '❌ Usage: node recall-engine.ts [search] "<query>" [--semantic | --keyword] [--exclude <conv-id>]',
      )
      process.exit(1)
    }

    let mode: RecallSearchMode = 'hybrid'
    if (args.includes('--semantic')) mode = 'semantic'
    if (args.includes('--keyword')) mode = 'keyword'

    searchRecall(query, {
      mode,
      excludeConversationIds: excludeIds.length > 0 ? excludeIds : undefined,
    }).then((hits) => {
      console.log(`\n🔍 Hybrid Semantic Recall Results (${hits.length} hits | Mode: ${mode}):\n`)
      if (hits.length === 0) {
        console.log('  No matching conversation sessions found.')
      } else {
        hits.forEach((h, i) => {
          console.log(
            `[${i + 1}] 🏷️ conv-${h.shortId} (Score: ${h.score} | Vector: ${h.vectorScore}, BM25: ${h.bm25Score})`,
          )
          console.log(`    📅 Date: ${h.mtime.toISOString().split('T')[0]} | Steps: ${h.stepCount}`)
          console.log(`    💬 Opening: "${h.firstPrompt}"`)
          console.log(`    📝 Match: ${h.snippet}\n`)
        })
      }
    })
  } else {
    console.log(
      'Hybrid Semantic Recall Engine. Use `node recall-engine.ts "<query>"` or `node recall-engine.ts list`',
    )
  }
}
