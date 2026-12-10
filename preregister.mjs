// Pre-registers each run's calls on Solana devnet before their outcome is known.
// The run's calls are written to a canonical JSON file; its SHA-256 goes into a Memo
// transaction. Anyone can recompute the hash and compare it with the on-chain memo,
// so the published track record cannot be edited after the fact.
// Devnet SOL is free: an ephemeral key is funded by the devnet faucet (requestAirdrop).
// No dependencies: ed25519 signing comes from node:crypto, the transaction is built by hand.
import { createHash, generateKeyPairSync, createPrivateKey, sign } from 'node:crypto';

const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function b58encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = '1' + s; }
  return s;
}

export function b58decode(str) {
  let n = 0n;
  for (const c of str) { const i = B58.indexOf(c); if (i < 0) throw new Error('bad base58'); n = n * 58n + BigInt(i); }
  const out = [];
  while (n > 0n) { out.unshift(Number(n % 256n)); n /= 256n; }
  for (const c of str) { if (c !== '1') break; out.unshift(0); }
  return Uint8Array.from(out);
}

const compactU16 = (n) => { const out = []; for (;;) { let b = n & 0x7f; n >>= 7; if (n) { out.push(b | 0x80); } else { out.push(b); return out; } } };

// A canonical, order-stable record of what the agent called in this run.
export function canonicalCalls(generatedAt, pools, decisionPolicy) {
  return JSON.stringify({
    agent: 'pool-scout', version: 1, ...(decisionPolicy ? { decisionPolicy } : {}), generatedAt,
    calls: pools.map((p) => ({ pool: p.poolAddress, mint: p.mint, verdict: p.verdict, liquidityUsd: p.liquidityUsd, priceUsd: p.priceUsd, flags: p.flags.map((f) => f.level + ':' + f.text) }))
      .sort((a, b) => (a.pool < b.pool ? -1 : 1)),
  });
}

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

function newKeypair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { privateKey, pub: new Uint8Array(pub) };
}

function keypairFromSecret(secret) {
  // Accepts a Solana CLI style JSON array of 64 bytes (seed + public key).
  const bytes = Uint8Array.from(JSON.parse(secret));
  const seed = bytes.subarray(0, 32);
  const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(seed)]);
  return { privateKey: createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' }), pub: bytes.subarray(32, 64) };
}

export function buildMemoTx(payer, blockhash, memo) {
  const data = Buffer.from(memo, 'utf8');
  const message = Buffer.from([
    1, 0, 1, // 1 signature, 0 read-only signed, 1 read-only unsigned (the memo program)
    ...compactU16(2), ...payer.pub, ...b58decode(MEMO_PROGRAM),
    ...b58decode(blockhash),
    ...compactU16(1), 1, ...compactU16(0), ...compactU16(data.length), ...data,
  ]);
  const signature = sign(null, message, payer.privateKey);
  return { tx: Buffer.concat([Buffer.from(compactU16(1)), signature, message]), signature: b58encode(signature), message };
}

// Signs a message with the agent's key: verifiable with any ed25519 / Solana tool.
export function signMessage(payer, message) {
  return b58encode(sign(null, Buffer.from(message, 'utf8'), payer.privateKey));
}

export async function preregister({ rpcUrl, memo, secret, log = console.error }) {
  const call = async (method, params) => {
    const res = await fetch(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const j = await res.json();
    if (j.error) throw new Error(`${method}: ${j.error.message}`);
    return j.result;
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const payer = secret ? keypairFromSecret(secret) : newKeypair();
  const address = b58encode(payer.pub);
  // Always: an ed25519 signature of the memo by the agent's Solana key, plus the CI run that logged it.
  const out = { signer: address, memo, memoSignature: signMessage(payer, memo) };
  const run = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : null;
  if (run) { out.ciRun = run; console.log(`::notice title=Pool Scout pre-registration::${memo} signed by ${address}: ${out.memoSignature}`); }
  // When the key holds devnet SOL, also write the memo on-chain.
  try {
    let balance = (await call('getBalance', [address, { commitment: 'confirmed' }])).value;
    if (balance < 10000 && !secret) {
      try { await call('requestAirdrop', [address, 10_000_000]); } catch (e) { throw new Error(`key is unfunded and ${e.message}`); }
      for (let i = 0; i < 20 && balance < 10000; i++) { await wait(1500); balance = (await call('getBalance', [address, { commitment: 'confirmed' }])).value; }
    }
    if (balance < 10000) throw new Error(`devnet key ${address} holds no SOL yet`);
    const { value: { blockhash } } = await call('getLatestBlockhash', [{ commitment: 'confirmed' }]);
    const { tx, signature } = buildMemoTx(payer, blockhash, memo);
    await call('sendTransaction', [tx.toString('base64'), { encoding: 'base64', preflightCommitment: 'confirmed' }]);
    // Only a transaction confirmed without error counts as on-chain proof; otherwise it stays SUBMITTED.
    out.onchainStatus = 'SUBMITTED'; out.submittedSignature = signature;
    for (let i = 0; i < 20; i++) {
      const st = (await call('getSignatureStatuses', [[signature]])).value[0];
      if (st?.err) { out.onchainStatus = 'FAILED'; throw new Error(`memo transaction failed: ${JSON.stringify(st.err)}`); }
      if (st?.confirmationStatus === 'confirmed' || st?.confirmationStatus === 'finalized') { out.onchainStatus = st.confirmationStatus.toUpperCase(); break; }
      await wait(1500);
    }
    if (out.onchainStatus === 'SUBMITTED') throw new Error(`memo transaction ${signature} not confirmed after 30 s`);
    delete out.submittedSignature;
    log(`Pre-registered on devnet (${out.onchainStatus}): ${signature}`);
    Object.assign(out, { signature, cluster: 'devnet', explorer: `https://explorer.solana.com/tx/${signature}?cluster=devnet` });
  } catch (e) { out.onchainError = e.message; log(`On-chain memo skipped: ${e.message}`); }
  return out;
}
