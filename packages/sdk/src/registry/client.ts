import type { ContractAddressRef, ResolutionSource } from '../types.js';
import { ClearanceError } from '../types.js';
import type { DeterministicChainSimulator, SimulatedBadgeRecord } from './simulator.js';

export interface ParsedContractUri {
  readonly genesisHash: string;
  readonly contract: ContractAddressRef;
}

const CONTRACT_URI_RE = /^ccd:([0-9a-fA-F]{32,64}):contract:(\d+),(\d+)$/;

export function parseConcordiumContractUri(uri: string): ParsedContractUri {
  const match = CONTRACT_URI_RE.exec(uri.trim());
  if (!match) {
    throw new ClearanceError(
      'INVALID_CONTRACT_URI',
      `Malformed Concordium contract URI: ${uri}`,
      400,
    );
  }
  return {
    genesisHash: match[1]!.toLowerCase(),
    contract: {
      index: BigInt(match[2]!),
      subindex: BigInt(match[3]!),
    },
  };
}

export interface BadgeLookupResult {
  readonly badgeId: string;
  readonly ownerAccount: string;
  readonly active: boolean;
  readonly agentCardUrl: string;
  readonly metadataHashHex: string;
  readonly resolutionSource: ResolutionSource;
  readonly latencyMs: number;
  readonly failoverReason?: string;
}

export interface GrpcFallbackProvider {
  getBadge(badgeId: string): Promise<SimulatedBadgeRecord | undefined>;
  getAccountPublicKey(account: string): Promise<string | undefined>;
  getLatestBlock(): Promise<{ blockHash: string; blockHeight: number }>;
}

export interface AgentRegistryClientOptions {
  readonly mcpBaseUrl: string;
  readonly grpcHost: string;
  readonly grpcPort: number;
  readonly timeoutMs?: number;
  readonly forceGrpc?: boolean;
  readonly circuitBreakerCooldownMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly grpcProvider?: GrpcFallbackProvider;
  readonly simulator?: DeterministicChainSimulator;
  readonly onFailover?: (reason: string, badgeId: string) => void;
}

export class AgentRegistryClient {
  private readonly mcpBaseUrl: string;
  private readonly timeoutMs: number;
  private readonly forceGrpc: boolean;
  private readonly cooldownMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly grpcProvider?: GrpcFallbackProvider;
  private readonly simulator?: DeterministicChainSimulator;
  private readonly onFailover?: (reason: string, badgeId: string) => void;

  private circuitOpenUntilMs = 0;
  public failoverCount = 0;
  public readonly grpcEndpoint: string;

  constructor(options: AgentRegistryClientOptions) {
    this.mcpBaseUrl = options.mcpBaseUrl.replace(/\/+$/, '');
    this.grpcEndpoint = `${options.grpcHost}:${options.grpcPort}`;
    this.timeoutMs = options.timeoutMs ?? 1500;
    this.forceGrpc = options.forceGrpc ?? false;
    this.cooldownMs = options.circuitBreakerCooldownMs ?? 15_000;
    this.fetchFn = options.fetchFn ?? fetch;
    this.grpcProvider = options.grpcProvider;
    this.simulator = options.simulator;
    this.onFailover = options.onFailover;
  }

  isCircuitOpen(nowMs = Date.now()): boolean {
    return nowMs < this.circuitOpenUntilMs;
  }

  resetCircuit(): void {
    this.circuitOpenUntilMs = 0;
  }

  async resolveBadge(badgeId: string): Promise<BadgeLookupResult> {
    const started = performance.now();
    const shouldSkipMcp = this.forceGrpc || this.isCircuitOpen();

    if (!shouldSkipMcp) {
      try {
        const remote = await this.fetchBadgeFromMcp(badgeId);
        return {
          ...remote,
          resolutionSource: 'mcp_primary',
          latencyMs: Math.round((performance.now() - started) * 100) / 100,
        };
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'mcp_error';
        this.failoverCount += 1;
        this.circuitOpenUntilMs = Date.now() + this.cooldownMs;
        this.onFailover?.(reason, badgeId);
        return this.resolveViaFallback(badgeId, started, reason);
      }
    }

    const reason = this.forceGrpc ? 'force_grpc' : 'circuit_open';
    return this.resolveViaFallback(badgeId, started, reason);
  }

  async resolveContractIndicesFromBadge(badgeId: string): Promise<{
    cis8004Contract: ContractAddressRef;
    cis8Contract: ContractAddressRef;
    resolutionSource: ResolutionSource;
  }> {
    if (!this.forceGrpc && !this.isCircuitOpen()) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await this.fetchFn(
          `${this.mcpBaseUrl}/v1/get-badge-JSON/${encodeURIComponent(badgeId)}`,
          { signal: controller.signal },
        );
        if (res.ok) {
          const body = (await res.json()) as {
            registry?: string;
            externalReference?: { contractAddress?: string };
          };
          if (body.registry && body.externalReference?.contractAddress) {
            return {
              cis8004Contract: parseConcordiumContractUri(body.registry).contract,
              cis8Contract: parseConcordiumContractUri(body.externalReference.contractAddress)
                .contract,
              resolutionSource: 'mcp_primary',
            };
          }
        }
      } catch {
        // Fall through to gRPC/simulator lookup.
      } finally {
        clearTimeout(timer);
      }
    }

    const rec = await this.lookupFallbackRecord(badgeId);
    if (!rec) {
      throw new ClearanceError('BADGE_NOT_FOUND', `Badge ${badgeId} not found`, 404);
    }
    return {
      cis8004Contract: rec.cis8004Contract,
      cis8Contract: rec.cis8Contract,
      resolutionSource: this.grpcProvider ? 'grpc_direct_fallback' : 'offline_simulator',
    };
  }

  async getAccountPublicKey(account: string): Promise<string | undefined> {
    if (this.grpcProvider) {
      return this.grpcProvider.getAccountPublicKey(account);
    }
    return this.simulator?.getAccountPublicKey(account);
  }

  async getLatestBlock(): Promise<{ blockHash: string; blockHeight: number }> {
    if (this.grpcProvider) {
      return this.grpcProvider.getLatestBlock();
    }
    if (this.simulator) {
      const head = this.simulator.getLatestBlock();
      return { blockHash: head.blockHash, blockHeight: head.blockHeight };
    }
    throw new ClearanceError(
      'NODE_UNAVAILABLE',
      `No gRPC provider available for ${this.grpcEndpoint}`,
      503,
    );
  }

  private async fetchBadgeFromMcp(badgeId: string): Promise<{
    badgeId: string;
    ownerAccount: string;
    active: boolean;
    agentCardUrl: string;
    metadataHashHex: string;
  }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const url = `${this.mcpBaseUrl}/v1/check-badge/${encodeURIComponent(badgeId)}`;
      const res = await this.fetchFn(url, { signal: controller.signal });
      if (res.status === 429) throw new Error('http_429');
      if (res.status >= 500) throw new Error(`http_${res.status}`);
      if (!res.ok) {
        throw new ClearanceError(
          'BADGE_LOOKUP_FAILED',
          `Registry rejected badge lookup with HTTP ${res.status}`,
          res.status,
        );
      }
      const data = (await res.json()) as {
        badgeId?: string;
        ownerAccount: string;
        active: boolean;
        agentCardUrl: string;
        metadataHashHex: string;
      };
      return {
        badgeId: data.badgeId ?? badgeId,
        ownerAccount: data.ownerAccount,
        active: data.active,
        agentCardUrl: data.agentCardUrl,
        metadataHashHex: data.metadataHashHex,
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('timeout');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  private async lookupFallbackRecord(badgeId: string): Promise<SimulatedBadgeRecord | undefined> {
    if (this.grpcProvider) {
      return this.grpcProvider.getBadge(badgeId);
    }
    return this.simulator?.getBadge(badgeId);
  }

  private async resolveViaFallback(
    badgeId: string,
    started: number,
    reason: string,
  ): Promise<BadgeLookupResult> {
    const record = await this.lookupFallbackRecord(badgeId);
    if (!record) {
      throw new ClearanceError(
        'BADGE_NOT_FOUND',
        `Badge ${badgeId} not found on ${this.grpcEndpoint}`,
        404,
      );
    }
    return {
      badgeId: record.badgeId,
      ownerAccount: record.ownerAccount,
      active: record.active,
      agentCardUrl: record.agentCardUrl,
      metadataHashHex: record.metadataHashHex,
      resolutionSource: this.grpcProvider ? 'grpc_direct_fallback' : 'offline_simulator',
      latencyMs: Math.round((performance.now() - started) * 100) / 100,
      failoverReason: reason,
    };
  }
}

/**
 * Direct TLS gRPC client factory backed by `@concordium/web-sdk/nodejs`.
 */
export async function createLiveGrpcBlockReader(host: string, port: number): Promise<{
  getConsensusBlock(): Promise<{ blockHash: string; blockHeight: number }>;
}> {
  const { ConcordiumGRPCNodeClient, credentials } = await import('@concordium/web-sdk/nodejs');
  const client = new ConcordiumGRPCNodeClient(host, port, credentials.createSsl());
  return {
    async getConsensusBlock() {
      const status = await client.getConsensusStatus();
      return {
        blockHash: status.lastFinalizedBlock.toString(),
        blockHeight: Number(status.lastFinalizedBlockHeight),
      };
    },
  };
}
