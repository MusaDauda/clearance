import { describe, expect, it, vi } from 'vitest';
import {
  AgentRegistryClient,
  DeterministicChainSimulator,
  parseConcordiumContractUri,
} from '../src/index.js';
import { encodeConcordiumAccount } from '../src/crypto/cis8.js';

const GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const OWNER = encodeConcordiumAccount(new Uint8Array(32).fill(0x11));

function makeSimulator() {
  const sim = new DeterministicChainSimulator();
  sim.registerBadge({
    badgeId: '12802:0:104',
    tokenId: 104n,
    ownerAccount: OWNER,
    ownerPublicKeyHex: 'aa'.repeat(32),
    agentCardUrl: 'https://acme-data.io/.well-known/agent-card.json',
    metadataHashHex: 'bb'.repeat(32),
    active: true,
    cis8004Contract: { index: 12802n, subindex: 0n },
    cis8Contract: { index: 12801n, subindex: 0n },
  });
  return sim;
}

describe('AgentRegistryClient', () => {
  it('parses canonical Concordium contract URIs', () => {
    const parsed = parseConcordiumContractUri(`ccd:${GENESIS}:contract:12802,0`);
    expect(parsed.genesisHash).toBe(GENESIS);
    expect(parsed.contract).toEqual({ index: 12802n, subindex: 0n });
  });

  it('resolves healthy requests from primary MCP endpoint', async () => {
    const sim = makeSimulator();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          badgeId: '12802:0:104',
          ownerAccount: OWNER,
          active: true,
          agentCardUrl: 'https://acme-data.io/.well-known/agent-card.json',
          metadataHashHex: 'bb'.repeat(32),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const client = new AgentRegistryClient({
      mcpBaseUrl: 'https://agent-registry-mcp.concordium.com',
      grpcHost: 'grpc.testnet.concordium.com',
      grpcPort: 20000,
      fetchFn: fetchMock,
      simulator: sim,
    });

    const result = await client.resolveBadge('12802:0:104');
    expect(result.resolutionSource).toBe('mcp_primary');
    expect(result.ownerAccount).toBe(OWNER);
    expect(client.failoverCount).toBe(0);
  });

  it('fails over automatically to gRPC provider on HTTP 429 and opens circuit breaker', async () => {
    const sim = makeSimulator();
    const onFailover = vi.fn();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('rate limited', { status: 429 }));

    const client = new AgentRegistryClient({
      mcpBaseUrl: 'https://agent-registry-mcp.concordium.com',
      grpcHost: 'grpc.testnet.concordium.com',
      grpcPort: 20000,
      timeoutMs: 300,
      fetchFn: fetchMock,
      onFailover,
      grpcProvider: {
        getBadge: async (id) => sim.getBadge(id),
        getAccountPublicKey: async (acc) => sim.getAccountPublicKey(acc),
        getLatestBlock: async () => sim.getLatestBlock(),
      },
    });

    const first = await client.resolveBadge('12802:0:104');
    expect(first.resolutionSource).toBe('grpc_direct_fallback');
    expect(first.failoverReason).toBe('http_429');
    expect(onFailover).toHaveBeenCalledOnce();
    expect(client.isCircuitOpen()).toBe(true);

    const second = await client.resolveBadge('12802:0:104');
    expect(second.resolutionSource).toBe('grpc_direct_fallback');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('fails over under timeout budget when MCP stalls', async () => {
    const sim = makeSimulator();
    const slowFetch = vi.fn<typeof fetch>().mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    );

    const client = new AgentRegistryClient({
      mcpBaseUrl: 'https://agent-registry-mcp.concordium.com',
      grpcHost: 'grpc.testnet.concordium.com',
      grpcPort: 20000,
      timeoutMs: 120,
      fetchFn: slowFetch,
      grpcProvider: {
        getBadge: async (id) => sim.getBadge(id),
        getAccountPublicKey: async (acc) => sim.getAccountPublicKey(acc),
        getLatestBlock: async () => sim.getLatestBlock(),
      },
    });

    const start = performance.now();
    const res = await client.resolveBadge('12802:0:104');
    const elapsed = performance.now() - start;
    expect(res.resolutionSource).toBe('grpc_direct_fallback');
    expect(res.failoverReason).toBe('timeout');
    expect(elapsed).toBeLessThan(1000);
  });
});
