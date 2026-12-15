import { ethers } from "ethers";
import { collectPairs } from "./pairs.js";
import { isContractRevert, scanResult, verifySepolia } from "./coverage.js";

const erc20 = new ethers.Interface([
    "function allowance(address,address) view returns (uint256)",
    "function decimals() view returns (uint8)",
    "function symbol() view returns (string)"
]);
const legacy = new ethers.Interface(["function symbol() view returns (bytes32)"]);
const multicall = new ethers.Interface([
    "function aggregate3((address target,bool allowFailure,bytes callData)[] calls) view returns ((bool success,bytes returnData)[])"
]);
const multicallAddress = "0xcA11bde05977b3631167028862bE2a173976CA11";
const maxPairs = 300;
const batchSize = 100;

function decode(iface, name, answer) {
    if (!answer?.success || !answer.returnData || answer.returnData === "0x") return null;
    try {
        return iface.decodeFunctionResult(name, answer.returnData)[0];
    } catch {
        return null;
    }
}

function symbolOf(answer) {
    try {
        const symbol = decode(erc20, "symbol", answer) ??
            ethers.decodeBytes32String(decode(legacy, "symbol", answer));
        return symbol?.slice(0, 64) || null;
    } catch {
        return null;
    }
}

async function singleReads(provider, block, batch) {
    let next = 0;
    const results = new Array(batch.length);
    async function worker() {
        while (next < batch.length) {
            const index = next++;
            const { target, callData } = batch[index];
            try {
                const returnData = await provider.send("eth_call", [{ to: target, data: callData }, block]);
                results[index] = { success: true, returnData };
            } catch (error) {
                if (!isContractRevert(error)) throw error;
                results[index] = { success: false, returnData: "0x" };
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(5, batch.length) }, worker));
    return results;
}

export async function readMany(provider, block, reads) {
    const results = [];
    for (let i = 0; i < reads.length; i += batchSize) {
        const batch = reads.slice(i, i + batchSize);
        const data = multicall.encodeFunctionData("aggregate3", [batch.map(read => ({ ...read, allowFailure: true }))]);
        try {
            const raw = await provider.send("eth_call", [{ to: multicallAddress, data }, block]);
            const [answers] = multicall.decodeFunctionResult("aggregate3", raw);
            if (answers.length !== batch.length) throw new Error("Incomplete batch");
            results.push(...answers);
        } catch (error) {
            // A provider outage must not fan out into hundreds of retries.
            if (!isContractRevert(error) && error.code !== "BAD_DATA") throw error;
            results.push(...await singleReads(provider, block, batch));
        }
    }
    return results;
}

export async function scanWallet(owner, provider) {
    await verifySepolia(provider);
    const block = await provider.send("eth_blockNumber", []);
    if (!ethers.isHexString(block) || !Number.isSafeInteger(Number(block))) throw new Error("Invalid head");
    const lastBlock = Number(block);
    const firstBlock = Math.max(0, lastBlock - 300);
    const observedAt = new Date().toISOString();
    const topics = [ethers.id("Approval(address,address,uint256)"), ethers.zeroPadValue(owner, 32)];
    const keys = new Set();
    let scannedFrom = lastBlock;
    for (let to = lastBlock; to >= firstBlock; to -= 10) {
        scannedFrom = Math.max(firstBlock, to - 9);
        const logs = await provider.send("eth_getLogs", [{
            fromBlock: ethers.toQuantity(scannedFrom), toBlock: ethers.toQuantity(to), topics
        }]);
        if (!Array.isArray(logs)) throw new Error("Invalid logs");
        collectPairs(logs, keys, maxPairs + 1);
        if (keys.size > maxPairs) break;
    }
    const pairs = [...keys].slice(0, maxPairs).map(key => {
        const [token, spender] = key.split("-");
        return { token, spender };
    });
    const tokens = [...new Set(pairs.map(pair => pair.token))];
    const metadata = tokens.flatMap(target => ["decimals", "symbol"].map(name => ({
        target, callData: erc20.encodeFunctionData(name)
    })));
    const allowances = pairs.map(({ token, spender }) => ({
        target: token, callData: erc20.encodeFunctionData("allowance", [owner, spender])
    }));
    const answers = await readMany(provider, block, [...metadata, ...allowances]);
    const meta = new Map(tokens.map((token, i) => {
        const decimals = decode(erc20, "decimals", answers[2 * i]);
        return [token, { decimals: decimals === null ? null : Number(decimals), symbol: symbolOf(answers[2 * i + 1]) }];
    }));
    const data = [];
    let skipped = 0;
    pairs.forEach((pair, i) => {
        const amount = decode(erc20, "allowance", answers[metadata.length + i]);
        if (amount === null) skipped++;
        else if (amount > 0n) data.push({
            id: data.length + 1, ...pair, ...meta.get(pair.token), amount: amount.toString(), revoked: false,
            isUnlimited: amount === ethers.MaxUint256, possibleMax96: amount === (1n << 96n) - 1n
        });
    });
    return { ...scanResult(data, keys.size, pairs.length, skipped), owner, firstBlock: scannedFrom,
        lastBlock, observedAt, pairsLowerBound: keys.size > maxPairs };
}
