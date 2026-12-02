# Patched-Vibe mode (fork)

## Status

Done (2026-12-02). Decision in ADR-0017; evidence in
`docs/research/2026-12-02-patched-vibe-mode.md`.

## Steps

1. Patch Vibe 3.2.0 behind env switches, and add the `initialize` marker
   (pi_extensions `vibe/pi-bridge-patch/`, with an installer that fails loudly).
2. Add the `patchedVibe` config. Allow a `toolPreTimeoutMs` above 60 s only in
   this mode; the default becomes one hour.
3. `PATCHED_VIBE_ENV` and `buildProviderProcessEnv({ patched })`. The
   allowlist is the bridge group alone, and the MCP entry carries
   `tool_timeout_sec`.
4. MCP bridge: a tool prefix, and an exposed-name function that aliases
   reserved names. Permission matching, transcript and delta follow it.
5. Provider:
   - Write Pi's system prompt, plus the alias line, to a private file.
   - Key the process pool on that file.
   - The rebuild prompt is the history alone.
   - Refuse a stock vibe-acp.

## Open

- The thinking level switches per process. The patched build could offer a
  session-only switch instead.
- The `vibe:*` skills remain in the prompt.
