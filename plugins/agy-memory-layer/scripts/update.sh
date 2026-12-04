#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
PLUGIN_NAME="agy-memory-layer"
AGY_PLUGINS_DIR="${HOME}/.gemini/antigravity-cli/plugins"
CONFIG_LINK="${HOME}/.gemini/config/plugins/${PLUGIN_NAME}"
MEMORY_ROOT="${HOME}/.gemini/memory"
SKIP_ACP=false

case "${AGY_MEMORY_SKIP_ACP:-}" in
  1|true|TRUE|yes|YES|on|ON) SKIP_ACP=true ;;
esac

for arg in "$@"; do
  case "$arg" in
    --no-acp) SKIP_ACP=true ;;
    *)
      echo "Unknown argument: $arg" >&2
      exit 1
      ;;
  esac
done

discover_acp_plugin_links() {
  if [ "$SKIP_ACP" = true ]; then
    return 0
  fi
  local home_real
  home_real="$(cd "${HOME}" 2>/dev/null && pwd -P || printf '%s' "${HOME}")"
  local default_gemini_real
  default_gemini_real="$(cd "${HOME}/.gemini" 2>/dev/null && pwd -P || printf '%s' "${HOME}/.gemini")"
  local t3_root="${home_real}/.t3/userdata/providers/antigravity"
  local candidates=""
  if [ -d "$t3_root" ] && [ ! -L "$t3_root" ]; then
    for profile in "$t3_root"/*; do
      if [ -d "$profile" ] && [ ! -L "$profile" ]; then
        local profile_real
        profile_real="$(cd "$profile" 2>/dev/null && pwd -P || true)"
        if [ -n "$profile_real" ]; then
          case "$profile_real" in
            "${home_real}/"*)
              if [ -d "$profile_real/config" ] || [ -d "$profile_real/antigravity-acp" ]; then
                candidates="${candidates}${profile_real}/config/plugins/${PLUGIN_NAME}"$'\n'
              fi
              ;;
          esac
        fi
      fi
    done
  fi
  if [ -n "${GEMINI_HOME:-}" ] && [ -d "${GEMINI_HOME}" ]; then
    local resolved_gemini_home
    resolved_gemini_home="$(cd "${GEMINI_HOME}" 2>/dev/null && pwd -P || true)"
    if [ -n "$resolved_gemini_home" ] && [ "$resolved_gemini_home" != "$default_gemini_real" ]; then
      local allow_gemini_home=false
      case "$resolved_gemini_home" in
        "${home_real}/"*) allow_gemini_home=true ;;
      esac
      case "${AGY_MEMORY_ALLOW_EXTERNAL_GEMINI_HOME:-}" in
        1|true|TRUE|yes|YES|on|ON) allow_gemini_home=true ;;
      esac
      if [ "$allow_gemini_home" = true ]; then
        if [ -d "$resolved_gemini_home/config" ] || [ -d "$resolved_gemini_home/antigravity-acp" ]; then
          candidates="${candidates}${resolved_gemini_home}/config/plugins/${PLUGIN_NAME}"$'\n'
        fi
      fi
    fi
  fi
  printf '%s' "$candidates" | awk 'NF && !seen[$0]++'
}

if [ -z "${HOME:-}" ] || [ "$HOME" = "/" ]; then
  echo "Refusing lifecycle operation with an unsafe HOME value." >&2
  exit 1
fi

assert_owned_or_absent() {
  local link_path="$1"
  if [ -L "$link_path" ]; then
    local existing_target
    existing_target="$(cd "$link_path" 2>/dev/null && pwd -P || true)"
    if [ -z "$existing_target" ] || [ ! -f "$existing_target/plugin.json" ] || ! grep -q '"name"[[:space:]]*:[[:space:]]*"agy-memory-layer"' "$existing_target/plugin.json"; then
      echo "Refusing to replace unowned symlink: $link_path" >&2
      exit 1
    fi
  elif [ -e "$link_path" ]; then
    echo "Refusing to replace non-symlink path: $link_path" >&2
    exit 1
  fi
}

replace_owned_symlink() {
  local link_path="$1"
  local target_path="$2"
  assert_owned_or_absent "$link_path"
  if [ -L "$link_path" ]; then rm -f "$link_path"; fi
  ln -s "$target_path" "$link_path"
}

echo "🔄 Refreshing Antigravity CLI Plugin: ${PLUGIN_NAME}"
echo "--------------------------------------------------"

TARGET_LINK="${AGY_PLUGINS_DIR}/${PLUGIN_NAME}"
assert_owned_or_absent "$TARGET_LINK"
assert_owned_or_absent "$CONFIG_LINK"
ACP_LINKS="$(discover_acp_plugin_links)"
while IFS= read -r acp_link; do
  if [ -n "$acp_link" ]; then
    assert_owned_or_absent "$acp_link"
  fi
done <<< "$ACP_LINKS"

# 1. Ensure scripts are executable
chmod +x "${PLUGIN_ROOT}/scripts/"*.sh

# 2. Re-link plugin directory to Antigravity plugins directory
mkdir -p "$AGY_PLUGINS_DIR"
replace_owned_symlink "$TARGET_LINK" "$PLUGIN_ROOT"
echo "✓ Symlink refreshed at ${TARGET_LINK}"
mkdir -p "$(dirname "$CONFIG_LINK")"
replace_owned_symlink "$CONFIG_LINK" "$PLUGIN_ROOT"
echo "✓ Config symlink refreshed at ${CONFIG_LINK}"

while IFS= read -r acp_link; do
  if [ -n "$acp_link" ]; then
    mkdir -p "$(dirname "$acp_link")"
    replace_owned_symlink "$acp_link" "$PLUGIN_ROOT"
    echo "✓ ACP profile symlink refreshed at ${acp_link}"
  fi
done <<< "$ACP_LINKS"

# 3. Validate Hooks and MCP server through the installed symlink
echo "🔍 Validating hook contracts..."
INJECT_OUTPUT="$(printf '{"workspacePaths":["%s"]}' "$(pwd)" | "$TARGET_LINK/scripts/hook-inject-memory.sh")"
printf '%s' "$INJECT_OUTPUT" | node -e 'const fs=require("node:fs");const steps=JSON.parse(fs.readFileSync(0,"utf8")).injectSteps;const bytes=(value)=>Buffer.byteLength(value,"utf8");if(!Array.isArray(steps)||steps.length===0||!steps.every((step)=>step&&typeof step.ephemeralMessage==="string"&&bytes(step.ephemeralMessage)>0&&bytes(step.ephemeralMessage)<=40000)||!steps[0].ephemeralMessage.includes("Authority Boundary"))process.exit(1)'
STOP_OUTPUT="$(printf '{"decision":"stop"}' | "$TARGET_LINK/scripts/hook-memory-status.sh")"
printf '%s' "$STOP_OUTPUT" | node -e 'const fs=require("node:fs");const value=JSON.parse(fs.readFileSync(0,"utf8"));if(value.decision!=="stop")process.exit(1)'
MCP_OUTPUT="$(printf '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","clientInfo":{"name":"updater","version":"1.0.0"}}}\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}\n' | "$TARGET_LINK/scripts/mcp-server.sh")"
printf '%s' "$MCP_OUTPUT" | node -e 'const fs=require("node:fs");const lines=fs.readFileSync(0,"utf8").split(/\r?\n/).filter(Boolean).map((l)=>JSON.parse(l));const init=lines.find((m)=>m.id===1);const list=lines.find((m)=>m.id===2);if(!init||!init.result||!init.result.serverInfo||init.result.serverInfo.name!=="agy-memory-layer"||!list||!list.result||!Array.isArray(list.result.tools)||list.result.tools.length!==6)process.exit(1)'
echo "✓ MCP server smoke check passed (6 tools)."
if command -v agy >/dev/null 2>&1; then
  agy plugin validate "$PLUGIN_ROOT" >/dev/null
  echo "✓ Plugin schema validated with agy."
else
  echo "ℹ️  agy CLI not found; plugin schema validation skipped."
fi
echo "✓ Hooks validated successfully."

# 4. Report status
echo "--------------------------------------------------"
echo "🎉 ${PLUGIN_NAME} installation refreshed from the current source!"
echo "Your memory in ${MEMORY_ROOT} is safely preserved."
