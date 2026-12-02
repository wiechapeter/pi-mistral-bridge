# Patched Vibe: what the 3.2.0 runtime can switch off, and what it costs

Date: 2026-12-02 · Fork branch `patched-vibe` · Feeds ADR-0017.

## Verified against

`mistral-vibe` 3.2.0 (PyPI, Python 3.12), Pi 1.7.0, the bridge at this branch.

## Findings

1. **Switches the runtime has and ACP does not reach.**
   - `mistralai_vibe_local_harness/vibe/_host.py` (`_integration_tool_groups`)
     builds every MCP group with `exposure="programmatic"`.
   - `vibe/app_server/_runtime.py` has disabled variants:
     `RustDisabledRuntimeToolFeature` (file system, background processes),
     `RustDisabledCommandEnvironment` and `RustDisabledLargeOutputPolicy`.
     It also has `RustProgrammaticToolSettings(mode="disabled")` and
     `RustPromptSettings(guidance="none")`.
   - `vibe/acp/agent.py` builds `SessionOptions` without `system_prompt`.
   - `_project_session_mcp_server` keeps `tool_timeout_sec` at 60.

   The file-system tools, command environment, background processes and
   large-output policy must be disabled together, or the runtime refuses the
   session.
2. **Result against a local fake completion endpoint.**
   - **Tools:** the model saw `bash`, `read` (the MCP tools) and `skill` only.
   - **Prompt:** the system prompt carried the client's text in "Use-case
     instructions", plus Vibe's skill section.
   - **Long calls:** a 65 s MCP call completed (stock: `mcp_transport_failed`
     at 60 s).
3. **Reserved names.** The Rust core refuses a direct tool named like a
   built-in one, even when that feature is off. Of Pi's built-in tools only
   `edit` is refused; `read`, `bash`, `write`, `grep`, `find` and `ls` pass.
   This was measured live with `pi --tools`; the refusal comes before any model
   request.
4. **Live, both priority models** (bwrap-local loaded):

   | model | task | tool calls | first-turn context |
   | --- | --- | --- | --- |
   | `deepseek-v4-1-flash-1017` | create, edit, count | `mcp_pi.bash` (one combined command) | 5,498 |
   | `zai-glm-5-3` | same | `write` + `bash` (parallel), `pi_edit` | 5,312 |
   | stock Vibe + ADR-0016, same task | | `pi__write`, … via `run_typescript` | 10,835 / 10,463 |

   On `zai-glm-5-3`:

   - `touch ~/x` failed with "Read-only file system", so bwrap applied.
   - `sleep 75 && echo slept-75` returned its output.

   On `deepseek-v4-1-flash-1017`, a 12-call read/bash task kept a clean
   context reading (5,469 → 8,072) and ended without compaction.
5. **Not reached.** The `vibe:*` skills come from the required built-in
   plugin `vibe` (`core/plugins/_enablement.py`, `_REQUIRED_BUILTIN_PLUGINS`).
   Emptying `plugin_skills`, the core's skill definitions, or the plugin
   contexts' skills changed nothing in the request, so the patch leaves them.
