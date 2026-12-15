export const SEPOLIA_CHAIN_ID = 11155111;

// staticNetwork caches ethers' first detection. Ask the RPC directly for each scan.
export async function verifySepolia(provider) {
    const chainId = await provider.send("eth_chainId", []);
    if (Number(chainId) !== SEPOLIA_CHAIN_ID) {
        throw Object.assign(new Error("Unexpected scan network"), { code: "WRONG_CHAIN" });
    }
}

export function scanResult(data, pairsFound, attempted, skipped) {
    const verified = attempted - skipped;
    const truncated = attempted < pairsFound;
    return {
        success: true, chainId: SEPOLIA_CHAIN_ID, data, pairsFound, verified, skipped,
        truncated, complete: verified === pairsFound
    };
}

// ethers wraps even unrelated JSON-RPC errors as CALL_EXCEPTION on eth_call.
// A missing revert payload alone is insufficient evidence of a contract failure.
export function isContractRevert(error) {
    if (error?.code !== "CALL_EXCEPTION") return false;
    return error.data != null || error.info?.error?.code === 3 ||
        /execution reverted/i.test(error.info?.error?.message ?? "");
}
