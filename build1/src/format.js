// truncateAddress shortens an address to 0x1234…abcd: "0x" plus 4 characters, then the last 4.
export const truncateAddress = (address) => {
    if (!address) return "";
    return `${address.slice(0, 6)}…${address.slice(-4)}`;
};

// formatAgo turns the seconds since the last scan into "6s ago", "3m ago" or "1h ago".
export const formatAgo = (seconds) => {
    if (seconds < 60) return `${seconds}s ago`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    return `${Math.floor(seconds / 3600)}h ago`;
};

// Format uint256 entirely as digits. ERC-20 decimals is uint8 and can exceed
// ethers' FixedNumber limit. If metadata is absent the raw amount remains usable.
export function formatAllowance(raw, decimals) {
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) return null;
    const digits = raw.padStart(decimals + 1, "0");
    const split = digits.length - decimals;
    const whole = BigInt(digits.slice(0, split)).toLocaleString("en-US");
    const fraction = digits.slice(split).replace(/0+$/, "");
    return fraction ? whole + "." + fraction : whole;
}

export function tokenSymbol(value) {
    if (typeof value !== "string") return "";
    const clean = value.replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
    const chars = Array.from(clean);
    return chars.length > 8 ? chars.slice(0, 8).join("") + "…" : clean;
}
