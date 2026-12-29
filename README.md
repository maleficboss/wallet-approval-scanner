# NAC

NAC is a wallet approval scanner. It finds the ERC-20 token approvals an Ethereum wallet
has given, flags the unlimited ones, and lets the wallet owner revoke them on-chain.

Built with React, Express and ethers.js v6. Runs against **Ethereum Sepolia** (testnet).
**Live:** [wallet-approval-scanner.onrender.com](https://wallet-approval-scanner.onrender.com). The backend runs on Render's free tier and sleeps after 15 minutes without traffic, so the first scan after a quiet spell can take about a minute.

![Scan results](docs/screenshot.png)

---

## The problem

Every time you use a DEX, a bridge or a lending app, you sign an `approve` transaction
that lets that contract move your tokens. Many dapps ask for `MaxUint256`, an unlimited
allowance, so you never have to approve again.

That allowance does not expire. It stays live after you stop using the dapp, and if the
contract is later exploited, the attacker can call `transferFrom` and drain the approved
token without you signing anything new.

This tool shows you what you have left open, and closes it.

---

## What it does

- Scans a wallet's `Approval` events from roughly the last hour and reads each approval's
  **live** allowance from the token contract, rather than trusting the amount in the
  original event. During testing, a wallet's approval screen showed "Unlimited" while the
  transaction it signed approved exactly the wallet's balance; the scanner showed the real
  amount.
- Flags unlimited approvals and highlights those rows.
- Formats amounts with each token's own `decimals`, falling back to the raw integer when a
  token doesn't expose them.
- Revokes an approval by sending `approve(spender, 0)` from the connected wallet, then
  re-reads the allowance on-chain and only reports success if it is actually zero.
- Links each revoke transaction to Sepolia Etherscan.

---

## How it works

The parts that were not obvious while building it:

**Log scanning is chunked.** `eth_getLogs` is filtered on
`topics[0] = keccak256("Approval(address,address,uint256)")` and
`topics[1] =` the owner address, left-padded to 32 bytes. Providers cap the block range a
single `eth_getLogs` call may cover, so the backend walks a 300-block lookback in 10-block
chunks instead of asking for the whole range at once. 300 blocks at ~12 seconds each is
roughly one hour of history, a deliberate limit (see Known limits).

**ERC-721 shares the event signature.** `Approval(address,address,uint256)` is the same for
ERC-20 and ERC-721, so NFT approvals match the same `topics[0]`. They are told apart by
shape: ERC-721 also indexes the token ID, giving **four** topics, while ERC-20 has three.
Four-topic logs are dropped in `backend/pairs.js`.

**Token/spender pairs are deduplicated before any contract call.** Approving the same
spender on the same token five times produces five logs but needs one `allowance()` read.
Pairs go into a `Set`, and each token's `decimals()` and `symbol()` are read once per
token, not once per pair.

**One snapshot per scan.** The server verifies Sepolia, records the current block and
uses it for every allowance and metadata call. The result includes the owner, block
range and observation time. A full window includes the current block and 300 preceding
blocks. Discovery stops at the 301st unique pair. In that case, the pair count is a
lower bound, and only the first 300 are checked.

**Multicall3 batches at most 100 reads.** For 157 spenders on one token, the scanner
needs 159 reads in two batches. For 157 different tokens it needs 471 reads in five
batches. If a batch reverts, only the failed batch falls back to individual calls with
up to five workers. The server permits four concurrent scans per instance. A scan
has a 25-second deadline, a 10-second timeout per RPC call and a 4 MiB limit per
RPC response. Disconnecting or cancelling stops outstanding work.

**Amounts stay exact.** The display formats the raw integer as decimal digits and
supports decimal counts from 0 through 255. Missing metadata falls back to the token
address or raw units. The maximum uint256 value is marked Unlimited. The maximum
uint96 value is marked as a possible 96-bit maximum because it may be a finite
allowance on another token. Both labels show the full amount.

**Privacy.** The frontend sends the address in the body of a no-store POST request.
The backend sends the lookup to the configured Sepolia provider. Application error
logs contain a request ID, elapsed time and a fixed category. The site serves its
own fonts. Render and the RPC provider can retain their own request logs. Review
retention and redaction settings with each service. The legacy GET route puts the
address in the request path, so use POST for new integrations.

**Rate limits answer properly.** A 429 from the provider comes back to the client as a 429
with a `Retry-After: 10` header and a readable message, not a generic 500.
Separately, each IP may start five scans a minute; past that the backend answers 429 with `Retry-After: 60`, so one visitor can't use up the RPC quota.
On Render, requests pass through Cloudflare and Render's own proxy before reaching Express, so `trust proxy` is set to exactly 3 hops. The number was checked on the live server, including with a forged `X-Forwarded-For` header. Set too low, every visitor shows up as a Cloudflare address and they all share one limit. Set too high, anyone can send a fake IP with each request and never hit the limit.

**Scan coverage is explicit.** Each scan checks the RPC chain ID against Sepolia. The
response includes `chainId`, `pairsFound`, `verified`, `skipped`, `truncated` and `complete`.
Verified pairs include zero allowances. Only positive allowances appear in `data`.
The UI reports an incomplete scan if any allowance could not be verified or the pair cap
was reached with more pairs left. Provider timeouts during fallback reads fail the scan.

**Revocation stays on Sepolia.** The app watches for wallet changes while preparing
the request, rechecks the owner and network, then sends a chain-bound request for
`approve(spender, 0)`. It keeps the wallet's transaction hash without waiting for a
second lookup. Revoked requires a successful receipt and a fresh allowance of zero.

**Pending transactions survive rescans and reloads.** The app stores unresolved
revokes in local storage under the chain, owner, token and spender. The transaction
hash is public. No private keys are stored. Scanning works without browser storage,
but revoking requires it. After a timeout or receipt error, use **Check status** on
Sepolia. This performs only reads and keeps the row locked until the outcome is
verified. If no hash was returned, check wallet activity before taking further action.
Clearing site data removes these local records. They do not sync across devices.

---

## Stack

| | |
|---|---|
| Frontend | React 19, Vite 8 |
| Backend | Node.js, Express 5 |
| Chain | ethers.js v6, Alchemy JSON-RPC, Ethereum Sepolia |
| Contract reads | `eth_getLogs`, `allowance()`, `decimals()`, `symbol()` |
| Writes | `approve(spender, 0)` via an injected browser wallet |
| Hosting | Render: static site (frontend), web service (backend) |

---

## Running it locally

**You need:** Node 20.19+ (or 22.13+), a Sepolia RPC URL from Alchemy or another
provider, and a browser wallet such as MetaMask with a little Sepolia ETH for gas.

### Backend

```bash
cd backend
npm install
```

Create `backend/.env`:

```
RPC_URL=https://eth-sepolia.g.alchemy.com/v2/YOUR_KEY
PORT=3000
```

Optional: `ALLOWED_ORIGINS=https://your-frontend.example` (comma-separated). Without it, only the local Vite server (`localhost:5173`) may call the API.

`.env` is gitignored. Do not commit it.

```bash
npm start      # or: npm run dev  (requires nodemon)
```

The backend listens on `http://localhost:3000`.

### Frontend

```bash
cd build1
npm install
```

Create `build1/.env.local` (gitignored):

```
VITE_API_URL=http://localhost:3000
```

```bash
npm run dev
```

Vite serves on `http://localhost:5173`, which the backend allows by default. To allow
another origin, set `ALLOWED_ORIGINS` in `backend/.env`.

### Using it

1. Paste a Sepolia address. Until it's a valid address, the Scan button stays faded and a hint says why. Press **Scan wallet**. You don't need to connect a wallet to scan.
2. Approvals from the last ~hour appear under **Open approvals**. Unlimited ones carry an amber **Unlimited** tag.
3. To revoke, press **Connect wallet**. The connected wallet must be the one you scanned,
   and it must be on Sepolia. Otherwise the app tells you what to change instead of
   sending a transaction.
4. Press **Revoke** to review the full addresses, current and new allowance, and
   estimated Sepolia ETH fee. Choose **Continue to wallet** to recheck the allowance
   and request confirmation. The final fee can differ from the estimate.
5. Use **Cancel scan** to stop a lookup. The browser times out after 75 seconds to
   allow for a cold start. Changing the address clears the old result.

### API

| Route | Returns |
|---|---|
| `POST /approvals` | Live scan with a JSON body containing the `address` field |
| `GET /ready` | 200 if the RPC reports Sepolia, otherwise 503 |
| `GET /approvals/:address` | `{ success, data: [...] }`, a live scan of that address |
| `GET /approvals` | static sample data from `backend/list.js`; the frontend doesn't use it |

---

## Tests

Run `npm ci` and `npm test` in both `backend` and `build1`. In `build1`, also run
`npm run lint` and `npm run build`. The tests use synthetic data and a simulated
wallet, with no live signatures or RPC credentials. GitHub Actions runs the tests,
frontend lint and build, and dependency audits on pushes to main. Both packages
pin the ws dependency under ethers to 8.23.0. Revisit the override when updating ethers.

## Known limits

These are real constraints, not bugs:

- **Sepolia only.** Both the scanner and wallet checks require chain ID `11155111`.
- **About one hour of history.** The 300-block lookback keeps the scan inside free-tier
  RPC limits. A wallet's older approvals are not found. Covering full history needs an
  indexer or a paid log API, which is the main thing standing between this and a tool
  anyone could use on mainnet.
- **ERC-20 only.** NFT approvals, both single-token `approve` and `setApprovalForAll`, are
  not shown. An empty table does not mean the wallet has no NFT approvals.
- **At most 300 pairs per scan.** A wallet with more token/spender pairs in the window gets
  the first 300 and a note that the list is incomplete. Tokens whose `allowance()` reverts
  are skipped, and the results say how many.
- **No pagination or caching.** Every scan re-queries from scratch.
- **Allowance labels are hints.** Check the token contract and the exact amount before acting.
- **The per-IP limit depends on Render's network.** The 3-hop count matches Render's setup as of November 2026. If Render adds or removes a proxy, the limiter would count the wrong address without any error. The counts are also kept in memory, so they reset whenever the server restarts or sleeps.

---

## Roadmap

- [ ] Transaction simulation before signing, so the user sees the effect of a revoke
      before approving it
- [ ] Mainnet support with an indexed log source, removing the 1-hour window
- [ ] Batch revoke in a single confirmation
- [ ] Risk scoring for spender addresses

---

## Why it exists

I am a self-taught JavaScript developer, and this is the project I use to learn how
on-chain data behaves in practice rather than in a tutorial: real event logs, real
non-conforming tokens, real provider rate limits, real signing. Most of the detail in the
*How it works* section above is there because the first version broke on it.

[github.com/maleficboss](https://github.com/maleficboss)