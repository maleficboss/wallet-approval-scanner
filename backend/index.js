import "dotenv/config";
import express from "express";
import cors from "cors";
import { rateLimit } from "express-rate-limit";
import { collectPairs } from "./pairs.js";
import { verifySepolia, scanResult, isContractRevert } from "./coverage.js";
import mock from "./list.js";
import { ethers } from "ethers";

const app = express();
const port = process.env.PORT || 3000;
// RPC_URL is the node URL with the API key inside it, so it lives in .env and never reaches the client
const rpc = process.env.RPC_URL;
// one provider for the whole server, reused by every request.
// Each RPC request gives up after 10 seconds instead of ethers' default of 5 minutes,
// and the network is detected once, not re-checked before every call.
const rpcRequest = new ethers.FetchRequest(rpc || "http://127.0.0.1:8545");
rpcRequest.timeout = 10_000;
const rpcProvider = new ethers.JsonRpcProvider(rpcRequest, undefined, { staticNetwork: true });
// only the three ERC-20 reads the scan route needs
const erc20 = new ethers.Interface([
    "function allowance(address owner, address spender) view returns (uint256)",
    "function decimals() view returns (uint8)",
    "function symbol() view returns (string)"
]);
// Some older tokens (MKR, for example) return symbol() as bytes32 instead of a string
const erc20Bytes32 = new ethers.Interface(["function symbol() view returns (bytes32)"]);

// Multicall3 runs many read calls inside one eth_call. It sits at the same address on
// Sepolia, mainnet and most other chains: https://www.multicall3.com
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const multicall = new ethers.Contract(MULTICALL3, [
    "function aggregate3((address target, bool allowFailure, bytes callData)[] calls) view returns ((bool success, bytes returnData)[])"
], rpcProvider);

// Scan limits
// MAX_PAIRS: token/spender pairs read per scan; past this the response says truncated.
// BATCH_SIZE: reads packed into one Multicall3 call.
// SCAN_DEADLINE_MS: the route answers within this time, whatever the wallet holds.
const MAX_PAIRS = 300;
const BATCH_SIZE = 100;
const SCAN_DEADLINE_MS = 25_000;


// Render sends requests through Cloudflare and its own proxy: the client is 3 hops back. Verified with /ip, Nov 3 2026.
app.set("trust proxy", 3);


// CORS
// Allowed browser origins, comma-separated in ALLOWED_ORIGINS; local Vite by default
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "http://localhost:5173,http://127.0.0.1:5173")
    .split(",")
    .map((origin) => origin.trim());
    
app.use(cors({ origin: allowedOrigins }));
console.log("Allowed origins:", allowedOrigins);

// Rate limit: each IP may start 5 scans a minute. One scan costs ~31 getLogs calls plus
// 3 reads per approval, so this caps how much of the Alchemy quota one visitor can use.
// Counts live in memory, so they reset when the server restarts.
const scanLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 5,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { success: false, error: "Too many scans from your connection. Try again in a minute." },
});

// Helper: batched reads
// readMany takes a list of { target, callData } reads and returns one { success, returnData }
// per read, in the same order. Reads go through Multicall3 in batches of BATCH_SIZE, one
// eth_call per batch, so a wallet with 157 pairs costs 2 calls instead of 471.
// allowFailure is true, so one reverting token marks only its own read as failed.
// If Multicall3 itself can't be called (a chain without it), the reads fall back to
// plain eth_calls, at most 5 at a time. A rate limit is rethrown either way.
async function readMany(reads, deadline){
    const results = [];
    try{
        for(let i = 0; i < reads.length; i += BATCH_SIZE){
            checkDeadline(deadline);
            const batch = reads.slice(i, i + BATCH_SIZE)
                .map(({ target, callData }) => ({ target, allowFailure: true, callData }));
            const answers = await multicall.aggregate3.staticCall(batch);
            for(const answer of answers){
                results.push({ success: answer.success, returnData: answer.returnData });
            }
        }
        return results;
    }catch(error){
        if(isRateLimit(error) || error.code === "SCAN_TIMEOUT") throw error;
        console.error("Multicall3 failed, falling back to single calls:", error.code);
    }
    return readOneByOne(reads, deadline);
}

async function readOneByOne(reads, deadline){
    const results = new Array(reads.length);
    let next = 0;
    async function worker(){
        while(next < reads.length){
            const index = next++;
            checkDeadline(deadline);
            try{
                const returnData = await rpcProvider.call({ to: reads[index].target, data: reads[index].callData });
                results[index] = { success: true, returnData };
            }catch(error){
                // Only an individual contract revert is safe to treat as an unreadable pair.
                if(isRateLimit(error) || !isContractRevert(error)) throw error;
                results[index] = { success: false, returnData: "0x" };
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(5, reads.length) }, worker));
    return results;
}

// Helper: decode one read, or null when it failed or returned junk
function decode(iface, name, result){
    if(!result.success || result.returnData === "0x") return null;
    try{
        return iface.decodeFunctionResult(name, result.returnData)[0];
    }catch{
        return null;
    }
}

function decodeSymbol(result){
    const asString = decode(erc20, "symbol", result);
    if(asString !== null) return asString;
    const asBytes32 = decode(erc20Bytes32, "symbol", result);
    if(asBytes32 === null) return null;
    try{
        return ethers.decodeBytes32String(asBytes32) || null;
    }catch{
        return null;
    }
}

function isRateLimit(error){
    return error?.info?.error?.code === 429 || error?.error?.code === 429 || error?.code === 429 || error?.info?.responseStatus?.startsWith?.("429");
}

function checkDeadline(deadline){
    if(Date.now() > deadline){
        throw Object.assign(new Error("Scan took too long"), { code: "SCAN_TIMEOUT" });
    }
}

// Mock route
// GET /approvals sends back the fake list from list.js as-is. The frontend doesn't call it yet.
app.get("/approvals", (req, res) => {
    res.json(mock);
});


// Scan
// scanWallet does the scan for one valid address and returns the response body.
// deadline is a Date.now() value; past it, the next RPC step throws SCAN_TIMEOUT.
async function scanWallet(address, deadline){
    // Phase 1: Build the filter
    // hash is topic 0, the ID of the Approval event (keccak256 of its signature).
    // ERC-20 and ERC-721 share this signature; pairs.js separates them later.
    // The owner is an indexed parameter, stored in topic 1 as a 32-byte word,
    // so the address is left-padded with zeros to match it.
    // Then it asks the node for the newest block, which is where the scan starts.
    const hash = ethers.id("Approval(address,address,uint256)");
    const padTo32 = ethers.zeroPadValue(address, 32);
    await verifySepolia(rpcProvider);
    const latestBlock = await rpcProvider.getBlockNumber();

    // Phase 2: Set the block window
    // blockLimit is how far back to look. requestLimit is how many blocks one getLogs call
    // covers, kept small because free RPC plans cap the block range of eth_getLogs.
    // startFrom is the oldest block to include (never below block 0).
    // The walk goes newest to oldest, so the first chunk is the 10 blocks ending at latestBlock.
    // Both ends are included, so the window is 301 blocks: 31 calls, the last one a single block.
    const blockLimit = 300;
    const requestLimit = 10;
    const startFrom = Math.max(0, latestBlock - blockLimit);
    let allLogs = [];
    let currentToBlock = latestBlock;
    let currentFromBlock = Math.max(startFrom, currentToBlock - requestLimit + 1);

    // Phase 3: Fetch the logs chunk by chunk
    // One getLogs call per chunk, each awaited before the next, so the node never gets a burst.
    // The filter has no contract address, so it matches Approval events from every token.
    // Topics: [event ID, owner]. Topic 2 (the spender) is left open, so every spender matches.
    // After each call the window slides down one chunk; the last chunk is clamped at startFrom,
    // and the loop ends once currentToBlock drops below startFrom.
    while(currentToBlock >= startFrom){
        checkDeadline(deadline);
        const filter = {
            fromBlock: currentFromBlock,
            toBlock: currentToBlock,
            topics: [
                hash, padTo32
            ]
        }
        const logs = await rpcProvider.getLogs(filter);
        allLogs = [...allLogs, ...logs];
        currentToBlock = currentFromBlock - 1;
        currentFromBlock = Math.max(startFrom, currentToBlock - requestLimit + 1);
    }

    // Phase 4: Deduplicate token/spender pairs
    // collectPairs drops NFT approvals and returns a Set of "token-spender" strings.
    // Ten approvals to the same spender become one entry: only the current allowance matters,
    // and Phase 5 reads that live from the token contract instead of trusting old log values.
    const dedup = collectPairs(allLogs);

    // Phase 5: Read the live state of each pair
    // Pairs past MAX_PAIRS are left out and the response says truncated: true.
    // decimals() and symbol() are read once per token, not once per pair: wallet A in the
    // Dec 7 audit had 157 spenders on one token and used to fetch its decimals 157 times.
    // allowance() is read once per pair. All reads go through readMany (Multicall3).
    // A pair whose allowance() read fails is skipped and counted, instead of failing the scan.
    const allPairs = [...dedup].map((concat) => {
        // addresses never contain "-", so splitting on it is safe
        const [token, spender] = concat.split("-");
        return { token, spender };
    });
    const pairs = allPairs.slice(0, MAX_PAIRS);
    const tokens = [...new Set(pairs.map((pair) => pair.token))];

    const metaReads = tokens.flatMap((token) => [
        { target: token, callData: erc20.encodeFunctionData("decimals") },
        { target: token, callData: erc20.encodeFunctionData("symbol") }
    ]);
    const allowanceReads = pairs.map(({ token, spender }) => ({
        target: token, callData: erc20.encodeFunctionData("allowance", [address, spender])
    }));
    const answers = await readMany([...metaReads, ...allowanceReads], deadline);

    const meta = new Map();
    tokens.forEach((token, i) => {
        meta.set(token, {
            decimals: decode(erc20, "decimals", answers[2 * i]),
            symbol: decodeSymbol(answers[2 * i + 1])
        });
    });

    let skipped = 0;
    const settleApproval = [];
    pairs.forEach((pair, i) => {
        const amount = decode(erc20, "allowance", answers[metaReads.length + i]);
        if(amount === null){
            skipped++;
            return;
        }
        const { decimals, symbol } = meta.get(pair.token);
        settleApproval.push({ amount, decimals, token: pair.token, spender: pair.spender, symbol });
    });

    // Phase 6: Shape the response
    // maxUint256 (2^256 - 1) is the standard "unlimited" approval.
    // maxUint96 (2^96 - 1) is the cap for tokens that store allowances as uint96, such as UNI and COMP.
    // Zero allowances are dropped: those approvals were revoked or fully spent.
    // isUnlimited is an exact match only; a huge but not-max amount counts as limited.
    // amount goes out as a string because JSON can't carry a BigInt.
    // id is the row's position in this response, numbered after filtering, so it can change
    // between scans. revoked is always false here; the frontend tracks revokes itself.
    const maxUint256 = ethers.MaxUint256;
    const maxUint96 = (1n << 96n) - 1n;
    const approval = settleApproval
        .filter(approve => approve.amount > 0n)
        .map((approve, index) => {
            const isUnlimited = approve.amount === maxUint256 || approve.amount === maxUint96;
            const tokenSymbol = approve.symbol || null;
            return{
                id: index + 1, isUnlimited, amount: approve.amount.toString(),
                decimals: approve.decimals === null ? null : Number(approve.decimals),
                token: approve.token, spender: approve.spender,
                revoked: false, symbol: tokenSymbol
            }
        });

    // Successful reads include zero allowances. Only positive amounts appear in data.
    return scanResult(approval, allPairs.length, pairs.length, skipped);
}

// Scan route
// GET /approvals/:address returns every ERC-20 approval the address gave in about the
// last 300 blocks (roughly an hour on Sepolia) that still has an allowance above zero.
// A bad address gets a 400 before any RPC call is made. The scan must finish within
// SCAN_DEADLINE_MS; if it doesn't, the client gets a clear 503 instead of waiting.
app.get("/approvals/:address", scanLimiter, async (req, res) => {
    if(!ethers.isAddress(req.params.address)){
        return res.status(400).json({success: false, error: "Invalid address"});
    }
    // getAddress adds a missing 0x and turns an ICAP address into a normal one, which
    // zeroPadValue needs (without it, those inputs passed isAddress and then crashed with a 500)
    const address = ethers.getAddress(req.params.address);

    const deadline = Date.now() + SCAN_DEADLINE_MS;
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
            reject(Object.assign(new Error("Scan took too long"), { code: "SCAN_TIMEOUT" }));
        }, SCAN_DEADLINE_MS);
    });

    try{
        // If the deadline wins, the scan keeps running in the background until its next
        // deadline check; the empty catch stops its later rejection from crashing the server.
        const scan = scanWallet(address, deadline);
        scan.catch(() => {});
        const body = await Promise.race([scan, timeout]);
        res.status(200).json(body);
    }
    catch(error){
        // Errors
        // The full error is logged on the server only.
        // A rate limit from the RPC provider becomes a 429 that tells the client to wait 10 seconds.
        // A scan past the deadline becomes a 503 that says why.
        // Everything else gets a fixed 500 message. The raw error never goes to the client,
        // because provider errors can carry the RPC URL, and the URL holds the API key.
        console.error(error);
        if(isRateLimit(error)){
            return res
                .set("Retry-After", "10")
                .status(429)
                .json({success: false, error: "The service is busy, try again in 10 seconds"});
        }
        if(error.code === "WRONG_CHAIN" || error.code === "TIMEOUT"){
            return res.status(503).json({success: false, error: "Could not verify Sepolia data. Please try again later."});
        }
        if(error.code === "SCAN_TIMEOUT"){
            return res
                .status(503)
                .json({success: false, error: "The scan timed out. Try again in a minute."});
        }

        res.status(500).json({success: false, error: "Something failed on our side"});
    }
    finally{
        clearTimeout(timer);
    }
});


app.listen(port, () => {
    console.log(`Running on ${port}`);
});