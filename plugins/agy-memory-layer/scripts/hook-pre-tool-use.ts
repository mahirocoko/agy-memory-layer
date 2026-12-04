#!/usr/bin/env node

/**
 * PreToolUse Hook for agy-memory-layer
 * Evaluates tool calls before execution to enforce Git safety, dependency gates,
 * file containment, and subagent capability boundaries.
 */

import { isDirectCliInvocation } from './cli-entrypoint.ts'
import {
  HOOK_PRE_TOOL_USE_STDIN_MAX_BYTES,
  HookStdinLimitError,
  type HookWorkspacePayload,
  isNonWorkspaceDirectory,
  readHookStdin,
  resolveHookWorkspacePath,
  writeHookOutputAndExit,
} from './hook-io.ts'
import { evaluatePreToolUse, type PreToolUsePayload } from './tool-guard.ts'

export type HookPreToolUseInput = PreToolUsePayload & HookWorkspacePayload

export function runPreToolUseHook(payload: HookPreToolUseInput) {
  const existingWorkspaces = Array.isArray(payload.workspacePaths) ? payload.workspacePaths : []
  const hasUsableWorkspace = existingWorkspaces.some(
    (entry) =>
      typeof entry === 'string' && entry.trim().length > 0 && !isNonWorkspaceDirectory(entry),
  )
  if (!hasUsableWorkspace) {
    const resolved = resolveHookWorkspacePath(payload)
    if (resolved) {
      return evaluatePreToolUse({ ...payload, workspacePaths: [resolved] })
    }
  }
  return evaluatePreToolUse(payload)
}

export function formatPreToolUseErrorDecision(err: unknown): {
  decision: 'deny' | 'force_ask'
  reason: string
} {
  if (err instanceof HookStdinLimitError) {
    return {
      decision: 'deny',
      reason: `PreToolUse payload exceeded stdin limit: ${err.message}`,
    }
  }
  return {
    decision: 'force_ask',
    reason: `Hook error fallback: ${err instanceof Error ? err.message : String(err)}`,
  }
}

if (isDirectCliInvocation(import.meta.url)) {
  void readHookStdin({
    maxBytes: HOOK_PRE_TOOL_USE_STDIN_MAX_BYTES,
    rejectOnLimit: true,
  })
    .then((raw) => {
      const payload: HookPreToolUseInput = raw.trim()
        ? (JSON.parse(raw) as HookPreToolUseInput)
        : { toolCall: { name: '' } }
      const result = runPreToolUseHook(payload)
      writeHookOutputAndExit(JSON.stringify(result))
    })
    .catch((err) => {
      writeHookOutputAndExit(JSON.stringify(formatPreToolUseErrorDecision(err)))
    })
}
