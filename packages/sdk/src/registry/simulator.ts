import { createHash } from 'node:crypto';
import type { ContractAddressRef } from '../types.js';

export interface SimulatedBadgeRecord {
  readonly badgeId: string;
  readonly tokenId: bigint;
  readonly ownerAccount: string;
  readonly ownerPublicKeyHex: string;
  readonly agentCardUrl: string;
  readonly metadataHashHex: string;
  readonly active: boolean;
  readonly cis8004Contract: ContractAddressRef;
  readonly cis8Contract: ContractAddressRef;
}

export interface SimulatedBlockHead {
  readonly blockHash: string;
  readonly blockHeight: number;
  readonly slotTimeMs: number;
}

export class DeterministicChainSimulator {
  private readonly badges = new Map<string, SimulatedBadgeRecord>();
  private readonly accountPublicKeys = new Map<string, string>();
  private readonly accountNonces = new Map<string, bigint>();
  private readonly accountBalancesMicroCcd = new Map<string, bigint>();
  private blockHeight = 9_412_100;
  private blockHash = createHash('sha256').update('concordium-testnet-9412100').digest('hex');

  registerBadge(record: SimulatedBadgeRecord): void {
    this.badges.set(record.badgeId, record);
    this.accountPublicKeys.set(record.ownerAccount, record.ownerPublicKeyHex.toLowerCase());
  }

  setAccountPublicKey(account: string, publicKeyHex: string): void {
    this.accountPublicKeys.set(account, publicKeyHex.toLowerCase());
  }

  getAccountPublicKey(account: string): string | undefined {
    return this.accountPublicKeys.get(account);
  }

  getBadge(badgeId: string): SimulatedBadgeRecord | undefined {
    return this.badges.get(badgeId);
  }

  setAccountBalanceMicroCcd(account: string, microCcd: bigint): void {
    this.accountBalancesMicroCcd.set(account, microCcd);
  }

  getAccountBalanceMicroCcd(account: string): bigint {
    return this.accountBalancesMicroCcd.get(account) ?? 20_000_000_000n;
  }

  nextAccountNonce(account: string): bigint {
    const current = this.accountNonces.get(account) ?? 1n;
    this.accountNonces.set(account, current + 1n);
    return current;
  }

  getLatestBlock(): SimulatedBlockHead {
    return {
      blockHash: this.blockHash,
      blockHeight: this.blockHeight,
      slotTimeMs: Date.now(),
    };
  }

  advanceBlocks(count = 1): SimulatedBlockHead {
    this.blockHeight += count;
    this.blockHash = createHash('sha256')
      .update(`concordium-testnet-${this.blockHeight}`)
      .digest('hex');
    return this.getLatestBlock();
  }
}
