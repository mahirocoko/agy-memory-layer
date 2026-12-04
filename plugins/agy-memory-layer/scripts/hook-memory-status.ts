#!/usr/bin/env node

/**
 * Stop hook for agy-memory-layer.
 *
 * Stop is an observation boundary, not a memory-approval boundary. It never
 * stages, commits, deletes Git locks, or launches background reflection work.
 * When reflection policy is explicitly set to 'step-count', it updates the
 * external step counter under memory.state/reflection-steps.json only.
 */

import * as os from 'node:os'
import * as path from 'node:path'
import { isDirectCliInvocation } from './cli-entrypoint.ts'
import { readHookStdin, resolveHookWorkspacePath, writeHookOutputAndExit } from './hook-io.ts'
import { getMemoryRepositoryStatus } from './memory-repository.ts'
import { recordAssistantStep } from './reflection-policy.ts'
import { resolveProjectSlug } from './workspace-identity.ts'

export type StopOutput = {
  decision: 'stop'
}

export type StopPayload = {
  workspacePaths?: string[]
  workspace_paths?: string[]
  workspaceRoots?: string[]
  workspace_roots?: string[]
  cwd?: string
  conversationId?: string
  conversation_id?: string
  terminationReason?: string
  termination_reason?: string
}

export function runStopHook(
  memoryRoot: string = process.env.AGY_MEMORY_DIR || path.join(os.homedir(), '.gemini', 'memory'),
  inputJson?: string,
): StopOutput {
  const status = getMemoryRepositoryStatus(memoryRoot)

  if (status.state !== 'clean') {
    const paths = status.changedPaths.slice(0, 8).join(', ')
    const suffix = paths ? ` Changed paths: ${paths}.` : ''
    console.error(
      `agy-memory-layer: ${status.summary}${suffix} Stop did not modify the repository.`,
    )
  }

  if (inputJson?.trim()) {
    try {
      const parsed: unknown = JSON.parse(inputJson)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const payload = parsed as StopPayload
        const terminationReason = payload.terminationReason ?? payload.termination_reason
        const conversationId = payload.conversationId ?? payload.conversation_id
        const isNormalTurnEnd =
          terminationReason === undefined ||
          terminationReason === '' ||
          terminationReason === 'NO_TOOL_CALL'
        const workspace = resolveHookWorkspacePath(payload) ?? ''
        if (isNormalTurnEnd && workspace) {
          const projectSlug = resolveProjectSlug(workspace, memoryRoot)
          recordAssistantStep(
            memoryRoot,
            projectSlug,
            typeof conversationId === 'string' ? conversationId : undefined,
          )
        }
      }
    } catch {
      // Stop hook must stay observational and never fail on malformed payload
    }
  }

  return { decision: 'stop' }
}

if (isDirectCliInvocation(import.meta.url)) {
  void readHookStdin()
    .then((stdinData) => {
      writeHookOutputAndExit(JSON.stringify(runStopHook(undefined, stdinData)))
    })
    .catch(() => {
      writeHookOutputAndExit(JSON.stringify({ decision: 'stop' }))
    })
}
