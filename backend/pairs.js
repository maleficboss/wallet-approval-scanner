import { ethers } from "ethers";

// The extra pair proves the result is incomplete without retaining all logs.
export function collectPairs(logs, pairs = new Set(), limit = 301) {
    for (const log of logs) {
        if (pairs.size >= limit) break;
        // ERC-721 indexes the token ID as a fourth topic.
        if (log.topics.length !== 3) continue;
        const asset = ethers.getAddress(log.address);
        const spender = ethers.getAddress(ethers.dataSlice(log.topics[2], 12));
        pairs.add(`${asset}-${spender}`);
    }
    return pairs;
}
