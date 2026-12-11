import { useCallback, useEffect, useState } from 'react';
import { AccountAddress, AccountTransactionType, CcdAmount, ContractAddress, Energy, ReceiveName } from '@concordium/web-sdk';
import { hexToBytes } from '@noble/hashes/utils';
import { Button } from '@/components/ui/button';
import pin from '@/lib/agent-budget-testnet.json';

const genesis = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
type Action = 'limits' | 'mint' | 'fund' | 'purchase' | 'approve' | 'withdraw';
type Entry = {action:Action; hash:string; id:number; amount:string; merchant:string; state:'submitted'|'paid'|'pending approval'|'finalized'|'rejected'};
type Budget = {balance:string;auto:string;daily:string};
function units(value:string) {
  if (!/^\d+(\.\d{1,6})?$/.test(value)) throw Error('Enter a positive amount with up to six decimal places.');
  const [whole, fraction=''] = value.split('.');
  const n = BigInt(whole!) * 1000000n + BigInt(fraction.padEnd(6,'0'));
  if(n<=0n || n>BigInt(Number.MAX_SAFE_INTEGER)) throw Error('Amount outside the supported range.');
  return Number(n);
}
export function WalletBudget({account,publicKey}:{account:string;publicKey:string}) {
  const storage = 'clearance.budget.v1.'+account+'.'+publicKey;
  const [entries,setEntries] = useState<Entry[]>(()=>JSON.parse(localStorage.getItem(storage)??'[]'));
  const [budget,setBudget]=useState<Budget|null>(null);
  const [auto,setAuto]=useState('100'), [daily,setDaily]=useState('500'), [fund,setFund]=useState('500'), [price,setPrice]=useState('75');
  const [merchant,setMerchant]=useState('3TfrrjCcHGciAwyQrMt3SnARHR1wBhzf9Fn4etYTekXhpNkd93');
  const [busy,setBusy]=useState(false), [error,setError]=useState('');
  const refresh=useCallback(async()=>{
    const r=await fetch('/api/v1/chain/agent-budget/'+account+'/'+publicKey,{cache:'no-store'});
    if(!r.ok)throw Error('Could not read the finalized agent budget.');
    setBudget((await r.json()).budget);
  },[account,publicKey]);
  useEffect(()=>{void refresh().catch(e=>setError(e.message));},[refresh]);
  const pending=entries.find(e=>e.state==='submitted');
  useEffect(()=>{
    if(!pending)return;
    let stopped=false;
    const poll=async()=>{
      try {
        const r=await fetch('/api/v1/chain/tx/'+pending.hash,{cache:'no-store'});
        if(!r.ok)return;
        const tx=await r.json();
        if(stopped || tx.status!=='finalized')return;
        const paid=tx.tokenEvents?.some((e:{eventType:string;to:string;amount:string;contract:string})=>e.eventType==='Transfer' && e.to===pending.merchant && e.amount===String(units(pending.amount)) && e.contract.replace(/\s/g,'')==='<13358,0>');
        const state:Entry['state']=tx.executionOutcome!=='success'?'rejected':pending.action==='purchase'?(paid?'paid':'pending approval'):pending.action==='approve'&&paid?'paid':'finalized';
        setEntries(prev=>{const next=prev.map(e=>e.hash===pending.hash?{...e,state}:e);localStorage.setItem(storage,JSON.stringify(next));return next;});
        await refresh();
      } catch(e){if(!stopped)setError(String(e));}
    };
    void poll();const timer=setInterval(()=>void poll(),2200);return()=>{stopped=true;clearInterval(timer);};
  },[pending,storage,refresh]);
  async function submit(action:Action, order?:Entry) {
    setBusy(true);setError('');
    try {
      const w=window.concordium;
      if(!w?.sendTransaction || await w.connect()!==account || await w.getSelectedChain?.()!==genesis)throw Error('Connect the same Concordium Testnet wallet.');
      const key=[...hexToBytes(publicKey)];
      const token=action==='mint'||action==='fund';
      const id=order?.id??Date.now()*1024+crypto.getRandomValues(new Uint16Array(1))[0]!%1024;
      let method:string=action;
      let params:Record<string,unknown>|unknown[];
      switch(action){
        case 'limits':params={key,auto_limit:units(auto),daily_limit:units(daily)};if(units(auto)>units(daily))throw Error('The daily limit must cover the automatic limit.');break;
        case 'mint':method='faucet_mint';params={amount:units(fund)};break;
        case 'fund':method='transfer';params=[{token_id:'',amount:String(units(fund)),from:{Account:[account]},to:{Contract:[{index:pin.index,subindex:0},'fund']},data:publicKey}];break;
        case 'purchase':AccountAddress.fromBase58(merchant);if(merchant===account)throw Error('Choose a different wallet as the merchant.');params={id,key,merchant,amount:units(price)};break;
        case 'approve':params={key,id};break;
        case 'withdraw':params=key;break;
      }
      const hash=await w.sendTransaction(account,AccountTransactionType.Update,{amount:CcdAmount.zero(),address:ContractAddress.create(BigInt(token?pin.tokenIndex:pin.index),0n),receiveName:ReceiveName.fromString((token?'clearance_cis2_teurq':'agent_budget')+'.'+method),maxContractExecutionEnergy:Energy.create(18000n)},params as Record<string,unknown>,token?pin.token:pin.budget);
      if(!/^[a-f0-9]{64}$/i.test(hash))throw Error('Wallet returned an invalid transaction hash.');
      const entry:Entry={action,hash,id,amount:order?.amount??(token?fund:price),merchant:order?.merchant??merchant,state:'submitted'};
      const next=[entry,...entries];localStorage.setItem(storage,JSON.stringify(next));setEntries(next);
    }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
  }
  const input=(label:string,value:string,set:(s:string)=>void)=><label className="block">{label}<input className="ml-2 border bg-background p-2" value={value} onChange={e=>set(e.target.value)}/></label>;
  return <fieldset disabled={busy||!!pending} className="space-y-3 border-t pt-4"><legend>Agent spending account</legend>
    {budget && <p>Available {Number(budget.balance)/1e6} tEURQ · Automatic limit {Number(budget.auto)/1e6} · Daily limit {Number(budget.daily)/1e6} (UTC)</p>}
    {input('Automatic limit (tEURQ)',auto,setAuto)}{input('Daily limit (tEURQ)',daily,setDaily)}<Button onClick={()=>void submit('limits')}>Save spending limits</Button>
    {input('Funding amount (tEURQ)',fund,setFund)}<Button onClick={()=>void submit('mint')}>Mint to my wallet</Button> <Button disabled={!budget} onClick={()=>void submit('fund')}>Fund my agent</Button> <Button disabled={!budget || budget.balance==='0'} onClick={()=>void submit('withdraw')}>Withdraw balance</Button>
    <p>Purchases pay the merchant directly. Orders above the automatic limit need a separate wallet approval.</p>
    {input('Merchant wallet',merchant,setMerchant)}{input('Purchase amount (tEURQ)',price,setPrice)}<Button disabled={!budget} onClick={()=>void submit('purchase')}>Place wallet order</Button>
    {error && <p role="alert">{error}</p>}
    {entries.map(e=><div key={e.hash}><a className="underline" target="_blank" rel="noreferrer" href={'https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash='+e.hash}>{e.action} · {e.state}</a>
    {e.state==='pending approval' && !entries.some(x=>x.action==='approve'&&x.id===e.id&&x.state!=='rejected') && <Button onClick={()=>void submit('approve',e)}>Approve {e.amount} tEURQ to {e.merchant}</Button>}</div>)}
  </fieldset>;
}
