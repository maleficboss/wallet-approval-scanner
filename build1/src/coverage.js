import { SEPOLIA_CHAIN_ID } from "./chain.js";

// Missing or inconsistent coverage must never look like a successful empty scan.
export function readCoverage(result) {
    const { chainId, success, data, pairsFound, verified, skipped, truncated, complete } = result;
    const countsValid = [pairsFound, verified, skipped].every(n => Number.isSafeInteger(n) && n >= 0);
    if (success !== true || chainId !== SEPOLIA_CHAIN_ID || !Array.isArray(data) ||
        !countsValid || verified < data.length || verified + skipped > pairsFound ||
        truncated !== (verified + skipped < pairsFound) || complete !== (verified === pairsFound)) {
        throw new Error("Unverified scan");
    }
    return { complete, pairsFound, verified, skipped, omitted: pairsFound - verified - skipped };
}
