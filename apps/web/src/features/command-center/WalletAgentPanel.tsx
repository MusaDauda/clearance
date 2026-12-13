import { WalletBudget } from './WalletBudget';
import { useState } from 'react';
import { AccountAddress, AccountTransactionType, CcdAmount, ContractAddress, Energy, ReceiveName } from '@concordium/web-sdk';
import { secp256k1 } from '@noble/curves/secp256k1';
import { ed25519 } from '@noble/curves/ed25519';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { keccak_256 } from '@noble/hashes/sha3';
import schemas from '@/lib/agent-registry-schemas.json';
import { connectBrowserWallet, useConcordiumWallet } from '@/lib/wallet';
import { Button } from '@/components/ui/button';

const genesis = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const utf8 = (text: string) => new TextEncoder().encode(text);
const receipt = (hash: string) => 'https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=' + hash;
type Chain = 'base' | 'solana';
interface Agent { account: string; chain: Chain; key: string; signature: string; registration?: string; badge?: string; complete?: boolean }

function generate(account: string, chain: Chain): Agent {
  const base = chain === 'base';
  const secret = (base ? secp256k1 : ed25519).utils.randomPrivateKey();
  try {
    const key = base ? secp256k1.getPublicKey(secret, true) : ed25519.getPublicKey(secret);
    const namespace = utf8(base ? 'eip155:84532' : 'solana:devnet');
    const parts = [namespace, namespace, utf8(base ? 'secp256k1-compressed' : 'ed25519'), key, utf8(base ? 'ethereum-personal-sign' : 'solana-ed25519')];
    const contract = new Uint8Array(16);
    new DataView(contract.buffer).setBigUint64(0, 12801n, true);
    const payload = concatBytes(utf8('CIS-8/v1/canonical'), AccountAddress.toBuffer(AccountAddress.fromBase58(account)), contract, hexToBytes(genesis),
      ...parts.map(part => { const length = new Uint8Array(4); new DataView(length.buffer).setUint32(0, part.length, true); return concatBytes(length, part); }));
    let signature: string;
    if (base) {
      const digest = keccak_256(concatBytes(utf8('\x19Ethereum Signed Message:\n' + payload.length), payload));
      const sig = secp256k1.sign(digest, secret);
      signature = sig.toCompactHex() + (27 + sig.recovery).toString(16);
    } else signature = bytesToHex(ed25519.sign(payload, secret));
    const keyHex = bytesToHex(key);
    const file = base ? { network: 'base-sepolia', publicKeyHex: keyHex, privateKey: '0x' + bytesToHex(secret) } : [...secret, ...key];
    const url = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url; link.download = 'clearance-' + chain + '-' + keyHex.slice(0, 12) + '.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { account, chain, key: keyHex, signature };
  } finally { secret.fill(0); }
}

export function WalletAgentPanel() {
  const { accountAddress } = useConcordiumWallet();
  const storageKey = 'clearance.testnet.wallet-agent.' + accountAddress;
  const [chain, setChain] = useState<Chain>('base');
  const [agent, setAgent] = useState<Agent | null>(() => {
    try { return JSON.parse(localStorage.getItem(storageKey) ?? 'null'); } catch { return null; }
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const archiveKey = storageKey + ".registered";
  const [registered, setRegistered] = useState<Agent[]>(() => JSON.parse(localStorage.getItem(archiveKey) ?? "[]"));
  function save(next: Agent) { if (next.complete || agent?.complete) { const item = next.complete ? next : agent!; const list = [...registered.filter(a => a.key !== item.key), item]; localStorage.setItem(archiveKey, JSON.stringify(list)); setRegistered(list); } localStorage.setItem(storageKey, JSON.stringify(next)); setAgent(next); }
  async function act(create: boolean) {
    setBusy(true); setMessage('');
    try {
      const connected = await connectBrowserWallet();
      if (!connected.accountAddress || connected.accountAddress !== accountAddress) throw Error('Reconnect the selected Testnet wallet and try again.');
      if (create) { save(generate(accountAddress!, chain)); return; }
      if (!agent || agent.account !== accountAddress) throw Error('Generate an agent for this wallet.');
      const wallet = window.concordium;
      if (!wallet?.sendTransaction || !wallet.getSelectedChain || await wallet.getSelectedChain() !== genesis) throw Error('Select Concordium Testnet in the browser wallet.');
      const base = agent.chain === 'base';
      const external_key = { namespace: base ? 'eip155:84532' : 'solana:devnet', key_type: base ? 'secp256k1-compressed' : 'ed25519', public_key: [...hexToBytes(agent.key)] };
      let current = agent;
      for (const stage of ['registration', 'badge'] as const) {
        const first = stage === 'registration';
        let hash = current[stage];
        if (!hash) {
          const method = first ? 'CIS-8.registerExternalKey' : 'CIS-8004.register';
          const parameters = first ? { external_key, proof: { scheme: base ? 'ethereum-personal-sign' : 'solana-ed25519', signature: [...hexToBytes(agent.signature)] }, metadata: [] }
            : { agent_uri: { None: [] }, metadata_hash: { None: [] }, external_reference: { Some: [{ contract_address: { index: 12801, subindex: 0 }, kind: { Cis8: [external_key] } }] }, initial_metadata: [] };
          setMessage('Confirm ' + method + ' in your wallet.');
          hash = await wallet.sendTransaction(accountAddress!, AccountTransactionType.Update, { amount: CcdAmount.zero(), address: ContractAddress.create(first ? 12801n : 12802n, 0n), receiveName: ReceiveName.fromString(method), maxContractExecutionEnergy: Energy.create(15000n) }, parameters, first ? schemas.cis8 : schemas.cis8004);
          if (!/^[a-f0-9]{64}$/i.test(hash)) throw Error('Wallet returned an invalid transaction hash.');
          current = { ...current, [stage]: hash }; save(current);
        }
        setMessage('Waiting for ' + stage + ' finality.');
        for (let attempt = 0; ; attempt++) {
          const res = await fetch('/api/v1/chain/tx/' + hash, {cache:'no-store'});
          const tx = res.ok ? await res.json() : null;
          if (tx?.status === 'finalized') {
            if (tx.executionOutcome !== 'success') { save({ ...current, [stage]: undefined }); throw Error('Transaction rejected. Inspect the transaction in your wallet before retrying.'); }
            break;
          }
          if (attempt === 24) throw Error('Transaction submitted. Resume registration to check finality.');
          await new Promise(resolve => setTimeout(resolve, 2000));
        }
      }
      save({ ...current, complete: true }); setMessage('Agent badge finalized.');
    } catch (e) { setMessage(e instanceof Error ? e.message : 'Wallet request failed.'); }
    finally { setBusy(false); }
  }
  return <section id="wallet-agents" tabIndex={-1} className="space-y-3 rounded border border-border p-4">
    <h2 className="font-semibold">My wallet agents</h2>
    <p>Generate an agent for your connected wallet. Save its private key file. Registration requires two wallet confirmations and Testnet CCD for fees.</p>
    <label>Agent network <select disabled={busy} value={chain} onChange={e => setChain(e.target.value as Chain)}><option value="base">Base Sepolia</option><option value="solana">Solana Devnet</option></select></label>
    <Button disabled={busy || !accountAddress || Boolean(agent && !agent.complete && agent.registration)} onClick={() => void act(true)}>Generate wallet agent</Button>
    {agent && <div className="space-y-2"><p className="break-all">{agent.chain} · {agent.key}</p>
      {!agent.complete && <Button disabled={busy} onClick={() => void act(false)}>{agent.registration ? 'Resume registration' : 'Register with my wallet'}</Button>}
      {agent.registration && <a className="block underline" href={receipt(agent.registration)} target="_blank" rel="noreferrer">Key registration receipt</a>}
      {agent.badge && <a className="block underline" href={receipt(agent.badge)} target="_blank" rel="noreferrer">Agent badge receipt</a>}</div>}
    <p role="status">{message}</p>{registered.length > 0 && <label>Registered agent <select value={agent?.complete ? agent.key : ""} onChange={e => {const a=registered.find(item=>item.key===e.target.value);if(a)save(a);}} disabled={busy || Boolean(agent?.registration && !agent.complete)}><option value="">Select registered agent</option>{registered.map(a=><option key={a.key} value={a.key}>{a.chain} · {a.key.slice(0,12)}</option>)}</select></label>}{agent?.complete && agent.account === accountAddress && <WalletBudget key={agent.key} account={agent.account} publicKey={agent.key}/>}</section>;
}

