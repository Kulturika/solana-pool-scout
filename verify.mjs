// Verifies that a run's calls were pre-registered on Solana devnet.
// Usage: node verify.mjs                 (checks docs/latest.json's run)
//        node verify.mjs <calls.json> <signature>
import { readFile } from 'node:fs/promises';
import { sha256 } from './preregister.mjs';

const RPC = process.env.SOLANA_DEVNET_RPC_URL || 'https://api.devnet.solana.com';
let [file, signature] = process.argv.slice(2);
if (!file) {
  const latest = JSON.parse(await readFile('docs/latest.json', 'utf8'));
  const pr = latest.preregistration || {};
  if (!pr.signature) { console.error('The latest run has no devnet pre-registration.'); process.exit(1); }
  file = `docs/${pr.file}`; signature = pr.signature;
}
const local = sha256(await readFile(file, 'utf8'));
const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [signature, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }] }) });
const tx = (await res.json()).result;
if (!tx) { console.error(`Transaction ${signature} not found on devnet.`); process.exit(1); }
const memo = tx.transaction.message.instructions.map((i) => i.parsed).find((p) => typeof p === 'string') || '';
const onchain = memo.match(/sha256:([0-9a-f]{64})/)?.[1];
const when = new Date(tx.blockTime * 1000).toISOString();
console.log(`File:      ${file}\nLocal:     sha256 ${local}\nOn-chain:  sha256 ${onchain} (devnet slot ${tx.slot}, ${when})\nMemo:      ${memo}`);
if (onchain === local) { console.log('MATCH: the calls in this file are exactly the ones committed on-chain at that time.'); }
else { console.log('MISMATCH: the file differs from what was committed on-chain.'); process.exit(2); }
