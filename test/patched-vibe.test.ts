// Patched-Vibe mode (fork only, ADR-0017): Pi's tools are served under their
// own names as direct tools, Pi's system prompt becomes Vibe's, and tool calls
// may run as long as Pi's own timeout allows. Every switch is an env key the
// patched vibe-acp reads; a stock vibe-acp must be refused, not used silently.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  normalizeContext,
  type Api,
  type Message,
  type Model,
  type Tool,
} from '@earendil-works/pi-ai';
import { loadConfig, type BridgeConfig } from '../src/config.ts';
import { createMcpBridge } from '../src/mcp-bridge.ts';
import { MistralProvider } from '../src/provider.ts';
import { HISTORY_PREAMBLE, historyPreamble, renderTranscript } from '../src/transcript.ts';
import {
  PATCHED_RESERVED_TOOL_NAMES,
  patchedToolName,
  PATCHED_VIBE_ENV,
  PI_BRIDGE_PATCH_META_KEY,
  VIBE_ENV,
  buildProviderProcessEnv,
} from '../src/vibe-protocol.ts';
import { isBridgeToolName } from '../src/acp-client.ts';
import { makeFakeSpawn, sendUpdate, type PromptScript } from './helpers/fake-acp-agent.ts';
import { writeFileSync, mkdirSync } from 'node:fs';

const SERVER = { name: 'pi', url: 'http://127.0.0.1:1/mcp', token: 't', toolPrefix: '' };

describe('config: patchedVibe (ADR-0017)', () => {
  function withConfig(raw: Record<string, unknown>): BridgeConfig {
    const home = mkdtempSync(join(tmpdir(), 'pmb-home-'));
    mkdirSync(join(home, '.pi', 'agent'), { recursive: true });
    writeFileSync(join(home, '.pi', 'agent', 'mistral-bridge.json'), JSON.stringify(raw));
    return loadConfig(mkdtempSync(join(tmpdir(), 'pmb-cwd-')), { home, onWarn: () => {} });
  }

  it('is off by default and keeps the 55 s pre-timeout', () => {
    const config = withConfig({});
    expect(config.patchedVibe).toBe(false);
    expect(config.toolPreTimeoutMs).toBe(55_000);
  });

  it('raises the default pre-timeout to one hour and allows more than 60 s', () => {
    expect(withConfig({ patchedVibe: true }).toolPreTimeoutMs).toBe(3_600_000);
    expect(withConfig({ patchedVibe: true, toolPreTimeoutMs: 600_000 }).toolPreTimeoutMs).toBe(
      600_000
    );
  });

  it('still refuses a pre-timeout above 60 s for a stock Vibe', () => {
    expect(() => withConfig({ toolPreTimeoutMs: 600_000 })).toThrow(/must not exceed 60000 ms/);
  });

  it('rejects a non-boolean value', () => {
    expect(() => withConfig({ patchedVibe: 'yes' })).toThrow(/patchedVibe/);
  });
});

describe('buildProviderProcessEnv with patched (ADR-0017)', () => {
  const env = buildProviderProcessEnv({
    modelAlias: 'zai-glm-5-3',
    mcpServer: SERVER,
    patched: { toolTimeoutSec: 3630, systemPromptFile: '/tmp/sp.md' },
  });

  it('switches the bridge group to direct tools and Vibe’s own tools off', () => {
    expect(env[PATCHED_VIBE_ENV.DIRECT_MCP_GROUPS]).toBe('mcp_pi');
    expect(env[PATCHED_VIBE_ENV.NO_BUILTIN_TOOLS]).toBe('1');
    expect(env[PATCHED_VIBE_ENV.PROGRAMMATIC_TOOLS]).toBe('0');
    expect(env[PATCHED_VIBE_ENV.CORE_GUIDANCE]).toBe('none');
    expect(env[PATCHED_VIBE_ENV.ENABLE_SUBAGENTS]).toBe('false');
    expect(env[PATCHED_VIBE_ENV.INCLUDE_COMMIT_SIGNATURE]).toBe('false');
    expect(JSON.parse(env[PATCHED_VIBE_ENV.DISABLED_SKILLS])).toEqual(['*']);
  });

  it('allows exactly the bridge tools under their own names', () => {
    expect(JSON.parse(env[VIBE_ENV.ENABLED_TOOLS])).toEqual(['pi_*']);
  });

  it('hands Pi’s system prompt over as a file and sets the MCP tool timeout', () => {
    expect(env[PATCHED_VIBE_ENV.ACP_SYSTEM_PROMPT_FILE]).toBe('/tmp/sp.md');
    expect(env[PATCHED_VIBE_ENV.SESSION_MCP_TOOL_TIMEOUT_SEC]).toBe('3630');
    expect(JSON.parse(env[VIBE_ENV.MCP_SERVERS])[0].tool_timeout_sec).toBe(3630);
  });

  it('sets none of these without patched', () => {
    const stock = buildProviderProcessEnv({ modelAlias: 'x', mcpServer: SERVER });
    for (const key of Object.values(PATCHED_VIBE_ENV)) expect(stock[key]).toBeUndefined();
    expect(JSON.parse(stock[VIBE_ENV.MCP_SERVERS])[0].tool_timeout_sec).toBeUndefined();
  });
});

describe('bare tool names (ADR-0017)', () => {
  it('the MCP bridge serves and resolves tools without the pi__ prefix', async () => {
    const bridge = await createMcpBridge({
      toolPrefix: '',
      tools: [{ name: 'bash', description: 'b', parameters: { type: 'object' } }],
    });
    try {
      expect(bridge.toolPrefix).toBe('');
      const response = await fetch(bridge.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${bridge.token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      });
      const text = await response.text();
      expect(text).toContain('"name":"bash"');
      expect(text).not.toContain('pi__bash');
    } finally {
      await bridge.close();
    }
  });

  it('serves a name Vibe reserves under a pi_ alias and resolves the alias back', async () => {
    expect(PATCHED_RESERVED_TOOL_NAMES).toContain('edit');
    expect(patchedToolName('edit')).toBe('pi_edit');
    expect(patchedToolName('bash')).toBe('bash');
    const bridge = await createMcpBridge({
      toolPrefix: '',
      exposedName: patchedToolName,
      batchWindowMs: 10,
      tools: [{ name: 'edit', description: 'e', parameters: { type: 'object' } }],
    });
    try {
      expect(bridge.exposedName('edit')).toBe('pi_edit');
      const batches: string[][] = [];
      bridge.onBatch((calls) => {
        batches.push(calls.map((c) => c.piToolName));
        bridge.deliverResults(
          calls.map((c) => ({ callId: c.callId, content: [{ type: 'text', text: 'done' }] }))
        );
      });
      const post = (body: unknown) =>
        fetch(bridge.url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${bridge.token}`,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify(body),
        }).then((r) => r.text());
      expect(await post({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })).toContain(
        '"name":"pi_edit"'
      );
      await post({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'pi_edit', arguments: {} },
      });
      expect(batches).toEqual([['edit']]);
    } finally {
      await bridge.close();
    }
  });

  it('a permission request for mcp_pi.<tool> is a bridge tool', () => {
    expect(isBridgeToolName('mcp_pi.bash', 'pi', '')).toBe(true);
    expect(isBridgeToolName('mcp_pi.bash', 'pi')).toBe(false);
    expect(isBridgeToolName('mcp_other.bash', 'pi', '')).toBe(false);
  });

  it('the transcript and preamble use the bare names', () => {
    const messages: Message[] = [
      {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'ls' } }],
      } as unknown as Message,
    ];
    const text = renderTranscript(messages, { toolName: patchedToolName });
    expect(text).toContain('--- past tool call bash ---');
    const edit = renderTranscript(
      [
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'c2', name: 'edit', arguments: {} }],
        } as unknown as Message,
      ],
      { toolName: patchedToolName }
    );
    expect(edit).toContain('--- past tool call pi_edit ---');
    expect(historyPreamble('')).not.toContain('pi__');
    expect(historyPreamble('')).toContain('normal tool-calling interface');
    expect(historyPreamble('pi__')).toBe(HISTORY_PREAMBLE);
  });
});

describe('MistralProvider with patchedVibe (ADR-0017)', () => {
  const MODEL = {
    id: 'devstral-small-latest',
    name: 'Devstral',
    api: 'mistral-bridge',
    provider: 'mistral-bridge',
    baseUrl: '',
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 100_000,
    maxTokens: 8_000,
  } as unknown as Model<Api>;
  const TOOLS: Tool[] = [
    { name: 'bash', description: 'Run', parameters: { type: 'object', properties: {} } } as Tool,
    { name: 'edit', description: 'Edit', parameters: { type: 'object', properties: {} } } as Tool,
  ];
  const CONFIG: BridgeConfig = {
    vibeAcpPath: '/opt/vibe-pi/bin/vibe-acp',
    providerName: 'mistral-bridge',
    askVibe: { enabled: false, defaultMode: 'ask', autoApprove: false },
    debug: false,
    processIdleTimeoutMs: 600_000,
    toolPreTimeoutMs: 3_600_000,
    abortWatchdogMs: 5_000,
    discoveryTimeoutMs: 30_000,
    startupDiscoveryTimeoutMs: 30_000,
    modelRefreshIntervalMs: 600_000,
    patchedVibe: true,
  };
  const textTurn: PromptScript = async (params, agent) => {
    await sendUpdate(agent, params.sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'ok' },
    });
    return { stopReason: 'end_turn' };
  };
  function context(systemPrompt: string, messages: Message[]) {
    return normalizeContext({ systemPrompt, messages, tools: TOOLS });
  }
  const user = (text: string): Message =>
    ({ role: 'user', content: text, timestamp: 0 }) as Message;

  async function run(provider: MistralProvider, ctx: ReturnType<typeof context>): Promise<void> {
    const stream = provider.streamSimple(MODEL, ctx, { sessionId: 's' });
    for await (const event of stream)
      if (event.type === 'error') throw new Error(event.error.errorMessage);
  }

  it('gives Pi’s system prompt to Vibe as a file, keeps it out of the user prompt, and respawns when it changes', async () => {
    const fake = makeFakeSpawn({
      promptScript: textTurn,
      initializeMeta: { [PI_BRIDGE_PATCH_META_KEY]: 1 },
    });
    const provider = new MistralProvider({
      config: CONFIG,
      cwd: '/work',
      spawnChild: fake.spawnChild,
      logDir: mkdtempSync(join(tmpdir(), 'pmb-log-')),
    });
    try {
      await run(provider, context('SYSTEM ONE', [user('hi')]));
      const env = fake.spawns[0].env;
      const sent = readFileSync(env[PATCHED_VIBE_ENV.ACP_SYSTEM_PROMPT_FILE], 'utf-8');
      expect(sent.startsWith('SYSTEM ONE\n\n')).toBe(true);
      // a renamed tool is named in the prompt, an unrenamed one is not
      expect(sent).toContain('`edit` is called `pi_edit`');
      expect(sent).not.toContain('`bash` is called');
      expect(env[PATCHED_VIBE_ENV.DIRECT_MCP_GROUPS]).toBe('mcp_pi');
      const prompt = fake.agents[0].recorded.find((r) => r.method === 'session/prompt');
      const text = (prompt?.params as { prompt: { text: string }[] }).prompt[0].text;
      expect(text).not.toContain('SYSTEM ONE');
      expect(text).not.toContain('run_typescript');
      expect(text.startsWith(historyPreamble(''))).toBe(true);

      await run(provider, context('SYSTEM TWO', [user('hi')]));
      expect(fake.spawns).toHaveLength(2);
      expect(
        readFileSync(fake.spawns[1].env[PATCHED_VIBE_ENV.ACP_SYSTEM_PROMPT_FILE], 'utf-8')
      ).toMatch(/^SYSTEM TWO\n\n/);
    } finally {
      await provider.dispose();
    }
  });

  it('refuses a vibe-acp that is not the patched build', async () => {
    const fake = makeFakeSpawn({ promptScript: textTurn });
    const provider = new MistralProvider({
      config: CONFIG,
      cwd: '/work',
      spawnChild: fake.spawnChild,
      logDir: mkdtempSync(join(tmpdir(), 'pmb-log-')),
    });
    try {
      await expect(run(provider, context('S', [user('hi')]))).rejects.toThrow(
        /not the pi-bridge patched Vibe/
      );
    } finally {
      await provider.dispose();
    }
  });
});
