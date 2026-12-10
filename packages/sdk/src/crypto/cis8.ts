import { createHash } from 'node:crypto';
import nacl from 'tweetnacl';
import { verifyMessage, type Hex } from 'viem';
import { privateKeyToAccount, publicKeyToAddress } from 'viem/accounts';
import type { ContractAddressRef } from '../types.js';

export const CIS8_DOMAIN_TAG = 'CIS-8/v1/canonical';

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_MAP = new Map<string, number>(
  [...BASE58_ALPHABET].map((ch, idx) => [ch, idx]),
);

export function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  let num = 0n;
  for (const b of bytes) {
    num = num * 256n + BigInt(b);
  }
  const chars: string[] = [];
  while (num > 0n) {
    const rem = Number(num % 58n);
    num /= 58n;
    chars.push(BASE58_ALPHABET[rem]!);
  }
  for (const b of bytes) {
    if (b === 0) chars.push('1');
    else break;
  }
  return chars.reverse().join('');
}

export function decodeBase58(input: string): Uint8Array {
  let num = 0n;
  for (const ch of input) {
    const val = BASE58_MAP.get(ch);
    if (val === undefined) {
      throw new Error(`Invalid Base58 character: ${ch}`);
    }
    num = num * 58n + BigInt(val);
  }
  const bytes: number[] = [];
  while (num > 0n) {
    bytes.push(Number(num % 256n));
    num /= 256n;
  }
  for (const ch of input) {
    if (ch === '1') bytes.push(0);
    else break;
  }
  return new Uint8Array(bytes.reverse());
}

/**
 * Decodes a Concordium Base58Check account address into its raw 32-byte payload.
 */
export function decodeConcordiumAccount(address: string): Uint8Array {
  const raw = decodeBase58(address);
  if (raw.length !== 37) {
    throw new Error(`Expected 37 Base58Check bytes for Concordium address, got ${raw.length}`);
  }
  const payload = raw.subarray(0, 33);
  const checksum = raw.subarray(33);
  const hash1 = createHash('sha256').update(payload).digest();
  const hash2 = createHash('sha256').update(hash1).digest();
  for (let i = 0; i < 4; i++) {
    if (checksum[i] !== hash2[i]) {
      throw new Error('Invalid Concordium address checksum');
    }
  }
  return new Uint8Array(payload.subarray(1, 33));
}

export function encodeConcordiumAccount(raw32: Uint8Array): string {
  if (raw32.length !== 32) {
    throw new Error('Concordium raw account address must be 32 bytes');
  }
  const payload = new Uint8Array(33);
  payload[0] = 0x01;
  payload.set(raw32, 1);
  const hash1 = createHash('sha256').update(payload).digest();
  const hash2 = createHash('sha256').update(hash1).digest();
  const full = new Uint8Array(37);
  full.set(payload, 0);
  full.set(hash2.subarray(0, 4), 33);
  return encodeBase58(full);
}

function writeLengthPrefixed(bytes: Uint8Array): Buffer {
  const header = Buffer.alloc(4);
  header.writeUInt32LE(bytes.length, 0);
  return Buffer.concat([header, Buffer.from(bytes)]);
}

function stripHexPrefix(hex: string): string {
  return hex.startsWith('0x') || hex.startsWith('0X') ? hex.slice(2) : hex;
}

export interface Cis8CanonicalInput {
  readonly principalAccount: string;
  readonly namespace: string;
  readonly keyType: 'secp256k1-compressed' | 'ed25519';
  readonly publicKeyHex: string;
  readonly cis8Contract: ContractAddressRef;
  readonly genesisHashHex: string;
}

/**
 * Serializes the canonical CIS-8 ownership message starting with the 18-byte
 * ASCII prefix `CIS-8/v1/canonical`.
 */
export function buildCis8CanonicalPayload(input: Cis8CanonicalInput): Uint8Array {
  const prefix = Buffer.from(CIS8_DOMAIN_TAG, 'ascii');
  const accountBytes = decodeConcordiumAccount(input.principalAccount);
  const namespaceBytes = writeLengthPrefixed(Buffer.from(input.namespace, 'utf8'));
  const keyTypeBytes = writeLengthPrefixed(Buffer.from(input.keyType, 'utf8'));
  const pubKeyBytes = writeLengthPrefixed(Buffer.from(stripHexPrefix(input.publicKeyHex), 'hex'));
  const scheme = input.keyType === 'ed25519' ? 'solana-ed25519' : 'ethereum-personal-sign';
  const schemeBytes = writeLengthPrefixed(Buffer.from(scheme, 'utf8'));

  const contractBuf = Buffer.alloc(16);
  contractBuf.writeBigUInt64LE(input.cis8Contract.index, 0);
  contractBuf.writeBigUInt64LE(input.cis8Contract.subindex, 8);

  const genesisBuf = Buffer.from(stripHexPrefix(input.genesisHashHex), 'hex');
  if (genesisBuf.length !== 32) {
    throw new Error(`Expected 32-byte genesis hash, got ${genesisBuf.length} bytes`);
  }

  return new Uint8Array(
    Buffer.concat([
      prefix,
      Buffer.from(accountBytes),
      contractBuf,
      genesisBuf,
      namespaceBytes,
      namespaceBytes,
      keyTypeBytes,
      pubKeyBytes,
      schemeBytes,
    ]),
  );
}

export function compressSecp256k1PublicKey(uncompressedHex: Hex): string {
  const raw = Buffer.from(stripHexPrefix(uncompressedHex), 'hex');
  if (raw.length !== 65 || raw[0] !== 0x04) {
    throw new Error('Expected 65-byte uncompressed secp256k1 public key');
  }
  const x = raw.subarray(1, 33);
  const yLast = raw[64]!;
  const prefix = (yLast & 1) === 0 ? 0x02 : 0x03;
  return Buffer.concat([Buffer.from([prefix]), x]).toString('hex');
}

export async function signCis8WithEvmKey(
  privateKeyHex: Hex,
  input: Omit<Cis8CanonicalInput, 'keyType' | 'publicKeyHex'>,
): Promise<{
  payload: Uint8Array;
  publicKeyCompressedHex: string;
  publicKeyUncompressedHex: Hex;
  derivedAddress: string;
  signatureHex: Hex;
}> {
  const account = privateKeyToAccount(privateKeyHex);
  const publicKeyCompressedHex = compressSecp256k1PublicKey(account.publicKey);
  const payload = buildCis8CanonicalPayload({
    ...input,
    keyType: 'secp256k1-compressed',
    publicKeyHex: publicKeyCompressedHex,
  });
  const signatureHex = await account.signMessage({ message: { raw: payload } });
  const derivedAddress = publicKeyToAddress(account.publicKey);
  return {
    payload,
    publicKeyCompressedHex,
    publicKeyUncompressedHex: account.publicKey,
    derivedAddress,
    signatureHex,
  };
}

export async function verifyCis8EvmSignature(params: {
  payload: Uint8Array;
  signatureHex: Hex;
  publicKeyUncompressedHex: Hex;
}): Promise<{ valid: boolean; derivedAddress: string }> {
  const derivedAddress = publicKeyToAddress(params.publicKeyUncompressedHex);
  const valid = await verifyMessage({
    address: derivedAddress,
    message: { raw: params.payload },
    signature: params.signatureHex,
  });
  return { valid, derivedAddress };
}

export function signCis8WithSolanaKey(
  secretKey64: Uint8Array,
  input: Omit<Cis8CanonicalInput, 'keyType' | 'publicKeyHex'>,
): {
  payload: Uint8Array;
  publicKeyHex: string;
  derivedAddress: string;
  signatureHex: string;
} {
  const keypair = nacl.sign.keyPair.fromSecretKey(secretKey64);
  const publicKeyHex = Buffer.from(keypair.publicKey).toString('hex');
  const payload = buildCis8CanonicalPayload({
    ...input,
    keyType: 'ed25519',
    publicKeyHex,
  });
  const sig = nacl.sign.detached(payload, keypair.secretKey);
  return {
    payload,
    publicKeyHex,
    derivedAddress: encodeBase58(keypair.publicKey),
    signatureHex: Buffer.from(sig).toString('hex'),
  };
}

export function verifyCis8SolanaSignature(params: {
  payload: Uint8Array;
  publicKeyHex: string;
  signatureHex: string;
}): { valid: boolean; derivedAddress: string } {
  const pub = Buffer.from(stripHexPrefix(params.publicKeyHex), 'hex');
  const sig = Buffer.from(stripHexPrefix(params.signatureHex), 'hex');
  if (pub.length !== 32 || sig.length !== 64) {
    return { valid: false, derivedAddress: '' };
  }
  const valid = nacl.sign.detached.verify(params.payload, sig, pub);
  return { valid, derivedAddress: encodeBase58(pub) };
}
