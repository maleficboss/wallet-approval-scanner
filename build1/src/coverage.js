import { ethers } from "ethers";
import { SEPOLIA_CHAIN_ID } from "./chain.js";

// Validate the network, owner, coverage and transaction targets before enabling actions.
export function readCoverage(result, expectedOwner) {
    const { chainId, success, data, pairsFound, verified, skipped, truncated, complete,
        firstBlock, lastBlock, observedAt, pairsLowerBound, owner } = result;
    const countsValid = [pairsFound, verified, skipped, firstBlock, lastBlock].every(n => Number.isSafeInteger(n) && n >= 0);
    if (success !== true || chainId !== SEPOLIA_CHAIN_ID || !Array.isArray(data) ||
        !countsValid || verified < data.length || verified + skipped > pairsFound ||
        verified + skipped > 300 || pairsFound > 301 || lastBlock < firstBlock || lastBlock - firstBlock > 300 ||
        typeof observedAt !== "string" || !Number.isFinite(Date.parse(observedAt)) ||
        owner !== expectedOwner || !ethers.isAddress(owner) || pairsLowerBound !== truncated ||
        truncated !== (verified + skipped < pairsFound) || complete !== (verified === pairsFound)) {
        throw new Error("Unverified scan");
    }
    const seen = new Set();
    for (const [index, row] of data.entries()) {
        const key = (row.token + ":" + row.spender).toLowerCase();
        if (row.id !== index + 1 || seen.has(key) || !ethers.isAddress(row.token) ||
            !ethers.isAddress(row.spender) || typeof row.amount !== "string" ||
            !/^[1-9][0-9]{0,77}$/.test(row.amount) || BigInt(row.amount) > ethers.MaxUint256) {
            throw new Error("Invalid approval");
        }
        seen.add(key);
    }
    return { complete, pairsFound, verified, skipped, omitted: pairsFound - verified - skipped,
        firstBlock, lastBlock, observedAt, pairsLowerBound };
}
