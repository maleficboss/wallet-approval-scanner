import { ethers } from "ethers";

export const SEPOLIA_CHAIN_ID = 11155111;
const chainId = ethers.toQuantity(SEPOLIA_CHAIN_ID);
const token = new ethers.Interface([
    "function approve(address spender, uint256 amount) returns (bool)",
    "function allowance(address owner, address spender) view returns (uint256)"
]);

function revokeTx({ owner, asset, spender }) {
    return { chainId, from: owner, to: asset, data: token.encodeFunctionData("approve", [spender, 0n]) };
}

async function verifyAllowance(wallet, { owner, asset, spender, amount }) {
    const data = token.encodeFunctionData("allowance", [owner, spender]);
    const raw = await wallet.request({ method: "eth_call", params: [{ to: asset, data }, "latest"] });
    const [current] = token.decodeFunctionResult("allowance", raw);
    if (current === 0n || current !== BigInt(amount)) {
        throw new Error("Allowance changed. Scan again before revoking.");
    }
}

export async function prepareRevoke(wallet, pair) {
    await requireSepolia(wallet);
    const accounts = await wallet.request({ method: "eth_accounts" });
    if (ethers.getAddress(accounts[0]) !== pair.owner) throw new Error("Wrong owner");
    await verifyAllowance(wallet, pair);
    const [gas, price] = await Promise.all([
        wallet.request({ method: "eth_estimateGas", params: [revokeTx(pair)] }),
        wallet.request({ method: "eth_gasPrice" })
    ]);
    await requireSepolia(wallet);
    return ethers.formatEther(BigInt(gas) * BigInt(price));
}

// Use the injected provider directly, so no network check is cached and the hash
// is available immediately, even when the node cannot yet look up the transaction.
export async function requestRevoke(wallet, pair, beforeSend) {
    const { owner } = pair;
    if (!wallet) throw new Error("No browser wallet found. Connect a wallet to revoke.");
    let changed = false;
    const invalidate = () => { changed = true; };
    const events = ["chainChanged", "accountsChanged", "disconnect"];
    for (const event of events) wallet.on(event, invalidate);
    try {
        const tx = revokeTx(pair);
        // Repeat after preparation. Even switching away and back cancels this attempt.
        for (let pass = 0; pass < 2; pass++) {
            const accounts = await wallet.request({ method: "eth_accounts" });
            if (!accounts?.length) throw new Error("Connect your wallet to revoke.");
            if (ethers.getAddress(accounts[0]) !== owner) throw new Error("Connect the wallet you scanned.");
            await requireSepolia(wallet);
            if (pass === 0) await verifyAllowance(wallet, pair);
        }
        if (changed) throw new Error("Wallet changed. Review the account and network again.");
        beforeSend();
        return await wallet.request({ method: "eth_sendTransaction", params: [tx] });
    } finally {
        for (const event of events) wallet.removeListener(event, invalidate);
    }
}

async function requireSepolia(wallet) {
    if (Number(await wallet.request({ method: "eth_chainId" })) !== SEPOLIA_CHAIN_ID) {
        throw new Error("Switch your wallet to Ethereum Sepolia.");
    }
}

// Read-only, including when resumed after a reload. Never interpret an unknown
// receipt, network change or unavailable allowance as permission to retry.
export async function checkRevoke(wallet, { owner, asset, spender, hash }, attempts = 1) {
    if (!wallet || !ethers.isHexString(hash, 32)) return "unconfirmed";
    let changed = false;
    const invalidate = () => { changed = true; };
    wallet.on("chainChanged", invalidate);
    try {
        for (let i = 0; i < attempts; i++) {
            if (i) await new Promise(resolve => setTimeout(resolve, 3000));
            await requireSepolia(wallet);
            const receipt = await wallet.request({ method: "eth_getTransactionReceipt", params: [hash] });
            if (changed) return "unconfirmed";
            if (!receipt) continue;
            if (receipt.transactionHash?.toLowerCase() !== hash.toLowerCase() ||
                ethers.getAddress(receipt.from) !== owner || ethers.getAddress(receipt.to) !== asset) {
                return "unconfirmed";
            }
            await requireSepolia(wallet);
            if (changed) return "unconfirmed";
            if (receipt.status === "0x0") return "failed";
            if (receipt.status !== "0x1") return "unconfirmed";
            const data = token.encodeFunctionData("allowance", [owner, spender]);
            const raw = await wallet.request({ method: "eth_call", params: [{ to: asset, data }, "latest"] });
            await requireSepolia(wallet);
            if (changed) return "unconfirmed";
            const [remaining] = token.decodeFunctionResult("allowance", raw);
            return remaining === 0n ? "revoked" : "failed";
        }
        return "unconfirmed";
    } finally {
        wallet.removeListener("chainChanged", invalidate);
    }
}
