import { createHash } from 'node:crypto';
import type { AgentCardDocument } from '../types.js';

/**
 * Deterministic RFC 8785 (JCS) JSON canonicalizer.
 * Keys are sorted by UTF-16 code units; undefined object entries are omitted.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null) return 'null';

  const kind = typeof value;
  if (kind === 'boolean' || kind === 'string') {
    return JSON.stringify(value);
  }
  if (kind === 'number') {
    const num = value as number;
    if (!Number.isFinite(num)) {
      throw new TypeError('RFC 8785 does not permit non-finite numbers');
    }
    return Object.is(num, -0) ? '0' : JSON.stringify(num);
  }
  if (kind === 'bigint') {
    return JSON.stringify((value as bigint).toString());
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => (entry === undefined ? 'null' : canonicalizeJson(entry))).join(',')}]`;
  }
  if (kind === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const pairs = keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(record[k])}`);
    return `{${pairs.join(',')}}`;
  }

  throw new TypeError(`Unsupported value type in canonical JSON: ${kind}`);
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

export function computeAgentCardHash(card: AgentCardDocument | Record<string, unknown>): string {
  return sha256Hex(canonicalizeJson(card));
}

export interface BuildAgentCardInput {
  readonly name: string;
  readonly description: string;
  readonly badge: string;
  readonly genesisHash: string;
  readonly cis8004Index: number;
  readonly cis8Index: number;
  readonly swarmIndex: number;
  readonly namespace: string;
  readonly keyType: 'secp256k1-compressed' | 'ed25519';
  readonly publicKeyHex: string;
  readonly principalAccount: string;
  readonly corporateLei: string;
  readonly perTxCapMinor: bigint | number;
  readonly dailyCapMinor: bigint | number;
  readonly allowedCategoriesMask: number;
  readonly currency?: string;
}

export function buildAgentCard(input: BuildAgentCardInput): {
  card: AgentCardDocument;
  canonicalJson: string;
  metadataHashHex: string;
} {
  const card: AgentCardDocument = {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: input.name,
    description: input.description,
    badge: input.badge,
    registry: `ccd:${input.genesisHash}:contract:${input.cis8004Index},0`,
    externalReference: {
      contractAddress: `ccd:${input.genesisHash}:contract:${input.cis8Index},0`,
      namespace: input.namespace,
      keyType: input.keyType,
      publicKey: input.publicKeyHex.toLowerCase(),
    },
    supportedTrust: [
      'concordium-id-backed',
      'cis8-ownership-proof',
      'clearance-swarm-kill-switch-v1',
      'web3id-corporate-lei-v1',
    ],
    policy: {
      swarmContract: `ccd:${input.genesisHash}:contract:${input.swarmIndex},0`,
      principalAccount: input.principalAccount,
      corporateLei: input.corporateLei,
      perTxCapMinor: input.perTxCapMinor.toString(),
      dailyCapMinor: input.dailyCapMinor.toString(),
      currency: input.currency ?? 'tEURQ',
      allowedCategoriesMask: input.allowedCategoriesMask,
    },
  };

  const canonicalJson = canonicalizeJson(card);
  return {
    card,
    canonicalJson,
    metadataHashHex: sha256Hex(canonicalJson),
  };
}
