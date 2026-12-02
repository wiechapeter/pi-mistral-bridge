# 0017 — Patched-Vibe mode (fork only)

## Status

Accepted for the fork `wiechapeter/pi-mistral-bridge` (2026-12-02). Not
proposed upstream: it breaks AGENTS §14 ("never patch Vibe's Python code").

## Context

On vibe-acp 3.2.0, MCP tools are programmatic only. The model reaches Pi's tools
through `run_typescript`, under a 60 s program budget, and beside Vibe's own
`bash`, `write_file` and `edit`, which the allowlist denies but still shows.
ADR-0016 names the paths, but the shape stays: prefixed names, an extra code
layer per call, no long-running commands, and about 5k tokens of Vibe's own
prompt for tools the session cannot use.

Vibe's local runtime already has the switches to remove each part:

- `exposure="direct"` for a tool group;
- disabled variants of the file-system, command, background-process and
  large-output features;
- `programmatic mode="disabled"` and `guidance="none"`;
- `SessionOptions.system_prompt`;
- an MCP `tool_timeout_sec`.

ACP does not reach any of them. Evidence: `docs/research/2026-12-02-patched-vibe-mode.md`.

## Decision Drivers

- The user's priority: Pi's tools (and Pi's bwrap sandbox) as first-class
  tools, on the Vibe allowance.
- A patch small enough to re-check on each Vibe release, inert unless the
  bridge sets its switches, and verifiable from the bridge.

## Options Considered

1. **Stay on stock Vibe with ADR-0016.** Pros: no patch. Cons: the shape
   above stays.
2. **Patch Vibe behind env switches, and add a bridge mode that sets them.**
   Pros: direct tools under Pi's names, Pi's system prompt, long calls, half
   the context. Cons: a pinned Vibe version to maintain; a separate install.
3. **Replace vibe-acp by direct API calls with Vibe's credentials.** Rejected:
   that is not "a Mistral harness via ACP", so it would not bill to Vibe.

## Decision

Option 2.

- **The patch** (`vibe-3.2.0-pi-bridge.patch` in pi_extensions `vibe/`) reads
  eight env switches (`PATCHED_VIBE_ENV`). It marks itself with `_meta`
  `pi-bridge-patch` in `initialize`.
- **The bridge,** with `patchedVibe: true`:
  - refuses a vibe-acp without that marker;
  - serves Pi's tools without a prefix, aliasing names Vibe reserves (`edit` →
    `pi_edit`, `PATCHED_RESERVED_TOOL_NAMES`);
  - writes Pi's system prompt (plus a line naming each alias) to a private
    file that the process key includes;
  - sends the history alone in the rebuild prompt;
  - sets Vibe's MCP tool timeout 30 s above `toolPreTimeoutMs` (default one
    hour).

## Consequences

- **Positive.** Both priority models made only direct Pi tool calls. The first
  turn's context fell from about 10.4k to about 5.4k tokens. A 75 s call
  completed, and bwrap still applied.
- **Negative.** A new system prompt means a new process. Each Vibe release
  needs the patch re-checked (the installer fails loudly). Vibe's bundled
  `vibe:*` skills (about 3k characters) and the `skill` tool remain, because
  they come from a required built-in plugin that this patch does not reach.
- **Follow-up.** In the patched mode the thinking level could switch per
  session instead of per process.
