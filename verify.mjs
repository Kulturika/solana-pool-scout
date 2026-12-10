// Verifies a run's pre-registered calls.
// Usage: node verify.mjs                       (the run in docs/latest.json)
//        node verify.mjs <latest.json-like file>
// Checks (1) the calls file still hashes to the registered SHA-256, (2) the agent's ed25519
// signature over the memo with its Solana key, and (3) if present, the memo transaction on devnet.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createPublicKey, verify } from 'node:crypto';
import { sha256, b58decode } from './preregister.mjs';

const RPC = process.env.SOLANA_DEVNET_RPC_URL || 'https://api.devnet.solana.com';
const src = process.argv[2] || 'docs/latest.json';
const pr = JSON.parse(await readFile(src, 'utf8')).preregistration;
if (!pr) { console.error('No pre-registration in ' + src); process.exit(1); }
let ok = true;
const local = sha256(await readFile(join(dirname(src), pr.file), 'utf8'));
console.log(`Calls file: ${pr.file}\n  sha256 now:        ${local}\n  sha256 registered: ${pr.sha256}  ${local === pr.sha256 ? 'MATCH' : 'MISMATCH'}`);
ok &&= local === pr.sha256;
if (pr.memoSignature) {
  const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(b58decode(pr.signer))]), format: 'der', type: 'spki' });
  const good = verify(null, Buffer.from(pr.memo, 'utf8'), key, Buffer.from(b58decode(pr.memoSignature))) && pr.memo.includes(`sha256:${pr.sha256}`);
  console.log(`Signature by agent key ${pr.signer}: ${good ? 'VALID' : 'INVALID'}\n  memo: ${pr.memo}${pr.ciRun ? `\n  logged with GitHub's timestamp in ${pr.ciRun}` : ''}`);
  ok &&= good;
}
if (pr.signature) {
  let tx = null;
  try {
    const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [pr.signature, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }] }) });
    tx = (await res.json()).result;
  } catch (e) { console.log(`Devnet RPC not reachable: ${e.message}`); }
  const memo = tx?.transaction.message.instructions.map((i) => i.parsed).find((p) => typeof p === 'string') || '';
  const good = memo.includes(`sha256:${local}`);
  console.log(`Devnet memo ${pr.signature}: ${good ? 'MATCH' : 'MISMATCH'}${tx ? ` (slot ${tx.slot}, ${new Date(tx.blockTime * 1000).toISOString()})` : ' (not found)'}`);
  ok &&= good;
}
console.log(ok ? 'VERIFIED: these are exactly the calls the agent registered at that time.' : 'NOT VERIFIED');
process.exit(ok ? 0 : 2);
