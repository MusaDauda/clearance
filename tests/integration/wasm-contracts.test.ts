import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const wasmDir = path.join(repoRoot, 'target', 'wasm32-unknown-unknown', 'release');

const CONTRACT_EXPECTATIONS: ReadonlyArray<{
  readonly file: string;
  readonly exports: readonly string[];
}> = [
  {
    file: 'clearance_swarm_registry.wasm',
    exports: [
      'init_clearance_swarm_registry',
      'clearance_swarm_registry.register_sub_agent',
      'clearance_swarm_registry.approve_high_value_order',
      'clearance_swarm_registry.revoke_sub_agent',
      'clearance_swarm_registry.revoke_all_swarm',
      'clearance_swarm_registry.verify_execution_clearance',
      'clearance_swarm_registry.consume_execution_clearance',
      'clearance_swarm_registry.get_swarm_status',
    ],
  },
  {
    file: 'clearance_cis2_teurq.wasm',
    exports: [
      'init_clearance_cis2_teurq',
      'clearance_cis2_teurq.faucet_mint',
      'clearance_cis2_teurq.transfer',
      'clearance_cis2_teurq.updateOperator',
      'clearance_cis2_teurq.balanceOf',
      'clearance_cis2_teurq.operatorOf',
      'clearance_cis2_teurq.tokenMetadata',
      'clearance_cis2_teurq.supports',
    ],
  },
  {
    file: 'clearance_escrow.wasm',
    exports: [
      'init_clearance_escrow',
      'clearance_escrow.lock_escrow',
      'clearance_escrow.commit_delivery',
      'clearance_escrow.reveal_delivery',
      'clearance_escrow.claim_timeout_refund',
      'clearance_escrow.get_escrow_receipt',
    ],
  },
  {
    file: 'clearance_reputation.wasm',
    exports: [
      'init_clearance_reputation',
      'clearance_reputation.submit_verified_feedback',
      'clearance_reputation.get_seller_reputation',
    ],
  },
];

describe('Compiled Concordium Wasm contracts', () => {
  for (const spec of CONTRACT_EXPECTATIONS) {
    it(`compiles ${spec.file} and exposes all expected entrypoints`, async () => {
      const bytes = readFileSync(path.join(wasmDir, spec.file));
      expect(bytes.byteLength).toBeGreaterThan(1024);
      expect([...bytes.subarray(0, 4)]).toEqual([0x00, 0x61, 0x73, 0x6d]);

      const module = await WebAssembly.compile(bytes);
      const fnExports = WebAssembly.Module.exports(module)
        .filter((entry) => entry.kind === 'function')
        .map((entry) => entry.name);

      for (const expected of spec.exports) {
        expect(fnExports).toContain(expected);
      }
    });
  }
});
