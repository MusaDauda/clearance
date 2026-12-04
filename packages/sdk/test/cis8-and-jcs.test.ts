import { describe, expect, it } from 'vitest';
import nacl from 'tweetnacl';
import {
  buildAgentCard,
  canonicalizeJson,
  computeAgentCardHash,
} from '../src/crypto/jcs.js';
import {
  buildCis8CanonicalPayload,
  CIS8_DOMAIN_TAG,
  decodeConcordiumAccount,
  encodeConcordiumAccount,
  signCis8WithEvmKey,
  signCis8WithSolanaKey,
  verifyCis8EvmSignature,
  verifyCis8SolanaSignature,
} from '../src/crypto/cis8.js';

const GENESIS_HEX = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const PRINCIPAL = encodeConcordiumAccount(new Uint8Array(32).fill(0x2a));

describe('RFC 8785 JCS and Agent Card hashing', () => {
  it('orders nested object keys deterministically and omits undefined', () => {
    const a = canonicalizeJson({ z: 1, a: { d: 4, b: 2, skip: undefined }, m: [3, -0] });
    const b = canonicalizeJson({ m: [3, 0], a: { b: 2, d: 4 }, z: 1 });
    expect(a).toBe('{"a":{"b":2,"d":4},"m":[3,0],"z":1}');
    expect(a).toBe(b);
  });

  it('detects single-byte agent card tampering', () => {
    const { card, metadataHashHex } = buildAgentCard({
      name: 'sub-agent-base-01',
      description: 'Procurement agent on Base',
      badge: '12802:0:104',
      genesisHash: GENESIS_HEX,
      cis8004Index: 12802,
      cis8Index: 12801,
      swarmIndex: 12850,
      namespace: 'eip155:8453',
      keyType: 'secp256k1-compressed',
      publicKeyHex: '02'.padEnd(66, 'a'),
      principalAccount: PRINCIPAL,
      corporateLei: '5493001KJTIIGC8Y1R12',
      perTxCapMinor: 50_000_000,
      dailyCapMinor: 200_000_000,
      allowedCategoriesMask: 3,
    });

    expect(metadataHashHex).toHaveLength(64);
    expect(computeAgentCardHash(card)).toBe(metadataHashHex);

    const tampered = { ...card, name: 'sub-agent-base-02' };
    expect(computeAgentCardHash(tampered)).not.toBe(metadataHashHex);
  });
});

describe('CIS-8 canonical payload and cross-chain signers', () => {
  it('starts with the exact 18-byte CIS-8/v1/canonical prefix and valid address', () => {
    const raw = decodeConcordiumAccount(PRINCIPAL);
    expect(raw).toHaveLength(32);

    const payload = buildCis8CanonicalPayload({
      principalAccount: PRINCIPAL,
      namespace: 'eip155:8453',
      keyType: 'secp256k1-compressed',
      publicKeyHex: '02'.padEnd(66, '1'),
      cis8Contract: { index: 12801n, subindex: 0n },
      genesisHashHex: GENESIS_HEX,
    });

    expect(Buffer.from(payload.subarray(0, 18)).toString('ascii')).toBe(CIS8_DOMAIN_TAG);
    expect(Buffer.from(payload.subarray(0, 18)).toString('hex')).toBe(
      '4349532d382f76312f63616e6f6e6963616c',
    );
    expect(Buffer.from(payload.subarray(18, 50))).toEqual(Buffer.from(raw));
  });

  it('signs and verifies EVM secp256k1 compressed sub-agent keys', async () => {
    const signed = await signCis8WithEvmKey(
      '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      {
        principalAccount: PRINCIPAL,
        namespace: 'eip155:8453',
        cis8Contract: { index: 12801n, subindex: 0n },
        genesisHashHex: GENESIS_HEX,
      },
    );

    expect(signed.publicKeyCompressedHex).toHaveLength(66);
    const verified = await verifyCis8EvmSignature({
      payload: signed.payload,
      signatureHex: signed.signatureHex,
      publicKeyUncompressedHex: signed.publicKeyUncompressedHex,
    });
    expect(verified.valid).toBe(true);
    expect(verified.derivedAddress).toBe(signed.derivedAddress);
  });

  it('signs and verifies Solana ed25519 sub-agent keys and rejects tampered payloads', () => {
    const kp = nacl.sign.keyPair();
    const signed = signCis8WithSolanaKey(kp.secretKey, {
      principalAccount: PRINCIPAL,
      namespace: 'solana:devnet',
      cis8Contract: { index: 12801n, subindex: 0n },
      genesisHashHex: GENESIS_HEX,
    });

    expect(signed.publicKeyHex).toHaveLength(64);
    expect(
      verifyCis8SolanaSignature({
        payload: signed.payload,
        publicKeyHex: signed.publicKeyHex,
        signatureHex: signed.signatureHex,
      }).valid,
    ).toBe(true);

    const mutated = new Uint8Array(signed.payload);
    mutated[mutated.length - 1] ^= 0xff;
    expect(
      verifyCis8SolanaSignature({
        payload: mutated,
        publicKeyHex: signed.publicKeyHex,
        signatureHex: signed.signatureHex,
      }).valid,
    ).toBe(false);
  });
});
