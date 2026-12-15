import { ethers } from "ethers";
import { SEPOLIA_CHAIN_ID } from "./chain.js";

const prefix = `pending-revoke:${SEPOLIA_CHAIN_ID}:`;

export function approvalKey({ owner, asset, spender }) {
    return prefix + [owner, asset, spender].map(address => ethers.getAddress(address)).join(":");
}

export function pendingFrom(storage) {
    const pending = {};
    for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!key?.startsWith(prefix)) continue;
        const [owner, asset, spender] = key.slice(prefix.length).split(":");
        const hash = storage.getItem(key);
        if (![owner, asset, spender].every(value => ethers.isAddress(value))) continue;
        if (key !== approvalKey({ owner, asset, spender })) continue;
        pending[key] = {
            owner, asset, spender, state: "unconfirmed",
            hash: ethers.isHexString(hash, 32) ? hash : null
        };
    }
    return pending;
}

// Reserve the pair before opening the prompt, including across page reloads.
// Block signing when storage is unavailable instead of losing track of a send.
export function reserve(storage, key) {
    if (storage.getItem(key) !== null) throw new Error("A revoke is already pending for this approval.");
    storage.setItem(key, "awaiting-wallet");
}

export function sentHash(error) {
    return [error?.info?.sendTransactionHash, error?.transactionHash, error?.data?.txHash,
        error?.data?.transactionHash, error?.hash].find(value => ethers.isHexString(value, 32));
}
