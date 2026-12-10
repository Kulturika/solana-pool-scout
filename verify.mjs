// Verifies a run's pre-registered calls.
// Usage: node verify.mjs                       (the run in docs/latest.json)
//        node verify.mjs <latest.json-like file>
// Each check prints one status:
//   HASH_MATCH / FAILED          the calls file still hashes to the registered SHA-256
//   SIGNATURE_VALID / UNSIGNED / FAILED
//                                the memo is exactly the expected text and carries a valid ed25519
//                                signature by the agent's fixed Solana key
//   ONCHAIN_CONFIRMED / UNKNOWN / FAILED
//                                if the run has one: the devnet memo transaction holds exactly that memo
//                                (UNKNOWN when the devnet RPC cannot be reached)
// Exit code: 0 verified (hash + signature, and on-chain where present and reachable), 2 failed,
// 3 not proven (unsigned, or on-chain status unknown).
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createPublicKey, verify } from 'node:crypto';
import { sha256, b58decode } from './preregister.mjs';

export const AGENT_KEY = 'GM9Zv5LXgsf2izRFBoD2aM8NMxPjC4MZX4ZZ9asNLD2T';
const expectedKey = process.env.POOL_SCOUT_AGENT_KEY || AGENT_KEY; // override only to verify a fork's own key
const RPC = process.env.SOLANA_DEVNET_RPC_URL || 'https://api.devnet.solana.com';
const src = process.argv[2] || 'docs/latest.json';
const run = JSON.parse(await readFile(src, 'utf8'));
const pr = run.preregistration;
if (!pr) { console.error('No pre-registration in ' + src); process.exit(2); }

let failed = false, unproven = false;
const result = (label, status, detail = '') => { console.log(`${status.padEnd(18)} ${label}${detail ? `\n                   ${detail}` : ''}`); };

// 1. Hash of the calls file
let local = null;
try { local = sha256(await readFile(join(dirname(src), pr.file), 'utf8')); } catch (e) { result(`calls file ${pr.file}`, 'FAILED', e.message); failed = true; }
if (local != null) {
  const ok = local === pr.sha256;
  result(`calls file ${pr.file}`, ok ? 'HASH_MATCH' : 'FAILED', `sha256 now ${local}, registered ${pr.sha256}`);
  failed ||= !ok;
}

// 2. The memo must be exactly what the agent writes for this run, signed by the agent's key.
const expectedMemos = [
  pr.decisionPolicy ? `pool-scout policy:${pr.decisionPolicy} ${run.generatedAt} ${pr.file} sha256:${pr.sha256}` : null,
  `pool-scout v1 ${run.generatedAt} ${pr.file} sha256:${pr.sha256}`, // format before decision-policy versions
].filter(Boolean);
if (!pr.memoSignature) { result('agent signature', 'UNSIGNED', 'this run was not signed: the hash alone does not prove when the calls were made'); unproven = true; }
else {
  const memoOk = expectedMemos.includes(pr.memo);
  const signerOk = pr.signer === expectedKey;
  let sigOk = false;
  try {
    const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(b58decode(pr.signer))]), format: 'der', type: 'spki' });
    sigOk = verify(null, Buffer.from(pr.memo, 'utf8'), key, Buffer.from(b58decode(pr.memoSignature)));
  } catch { sigOk = false; }
  const ok = memoOk && signerOk && sigOk;
  result(`agent signature by ${pr.signer}`, ok ? 'SIGNATURE_VALID' : 'FAILED',
    ok ? `memo: ${pr.memo}${pr.ciRun ? `\n                   logged with GitHub's timestamp in ${pr.ciRun}` : ''}`
      : [!signerOk && `signer is not the agent key ${expectedKey}`, !memoOk && 'memo is not exactly the expected text for this run', !sigOk && 'ed25519 signature does not verify'].filter(Boolean).join('; '));
  failed ||= !ok;
}

// 3. Devnet memo transaction, if the run has one
if (pr.signature) {
  let tx, reachable = true;
  try {
    const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [pr.signature, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }] }) });
    const j = await res.json();
    if (j.error) throw new Error(j.error.message);
    tx = j.result;
  } catch (e) { reachable = false; result(`devnet memo ${pr.signature}`, 'UNKNOWN', `devnet RPC not reachable: ${e.message}`); unproven = true; }
  if (reachable) {
    const memo = tx?.transaction?.message?.instructions?.map((i) => i.parsed).find((p) => typeof p === 'string');
    const ok = !!tx && !tx.meta?.err && memo === pr.memo;
    result(`devnet memo ${pr.signature}`, ok ? 'ONCHAIN_CONFIRMED' : 'FAILED', tx ? `slot ${tx.slot}, ${new Date(tx.blockTime * 1000).toISOString()}${ok ? '' : ', memo differs or transaction failed'}` : 'transaction not found');
    failed ||= !ok;
  }
}

if (failed) { console.log('\nFAILED: the registered calls do not check out.'); process.exit(2); }
if (unproven) { console.log('\nNOT PROVEN: nothing contradicts the record, but at least one check could not be completed (see above).'); process.exit(3); }
console.log(`\nVERIFIED: the calls file is unchanged and was signed by the agent key${pr.signature ? ' and anchored on Solana devnet' : ''} when the run was made.`);
process.exit(0);
