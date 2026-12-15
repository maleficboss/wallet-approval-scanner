import { useEffect, useRef, useState } from "react";
import { ethers } from "ethers";
import { checkRevoke, requestRevoke } from "./chain.js";
import { approvalKey, pendingFrom, reserve, sentHash } from "./pending.js";

function restore() {
    try {
        return pendingFrom(window.localStorage);
    } catch {
        return {};
    }
}

export function useRevokes(setWalletError) {
    const [status, setStatus] = useState(restore);
    const busy = useRef(new Set());

    function update(key, value) {
        setStatus(previous => ({ ...previous, [key]: value }));
    }

    function clearSettled() {
        const active = new Set(busy.current);
        setStatus(previous => Object.fromEntries(Object.entries(previous).filter(
            ([key, item]) => active.has(key) || item?.state === "unconfirmed"
        )));
    }

    useEffect(() => {
        function sync() {
            const pending = restore();
            for (const key of busy.current) delete pending[key];
            setStatus(previous => ({ ...previous, ...pending }));
        }
        window.addEventListener("storage", sync);
        return () => window.removeEventListener("storage", sync);
    }, []);

    async function reconcile(entry, attempts) {
        const key = approvalKey(entry);
        update(key, { ...entry, state: "confirming" });
        try {
            const state = await checkRevoke(window.ethereum, entry, attempts);
            if (state !== "unconfirmed") {
                const stored = window.localStorage.getItem(key);
                if (stored === entry.hash) window.localStorage.removeItem(key);
                else if (stored !== null) {
                    update(key, restore()[key]);
                    return;
                }
            }
            update(key, { ...entry, state });
        } catch {
            update(key, { ...entry, state: "unconfirmed" });
            setWalletError("Could not verify this transaction. Check again on Sepolia.");
        }
    }

    async function recheck(entry) {
        const key = approvalKey(entry);
        if (busy.current.has(key)) return;
        busy.current.add(key);
        setWalletError("");
        try {
            await reconcile(entry, 1);
        } finally {
            busy.current.delete(key);
        }
    }

    async function revoke(pair) {
        const key = approvalKey(pair);
        if (busy.current.has(key) || status[key]?.state === "unconfirmed") return;
        busy.current.add(key);
        setWalletError("");
        let reserved = false;
        let hash;
        try {
            update(key, { ...pair, state: "awaiting-wallet" });
            try {
                hash = await requestRevoke(window.ethereum, pair, () => {
                    reserve(window.localStorage, key);
                    reserved = true;
                });
            } catch (error) {
                if (!reserved) {
                    update(key, restore()[key]);
                    setWalletError(error.name === "Error" ? error.message : "Check your wallet and enable browser storage to revoke.");
                    return;
                }
                hash = sentHash(error);
                if (!hash && (error.code === 4001 || error.code === "ACTION_REJECTED")) {
                    window.localStorage.removeItem(key);
                    update(key, undefined);
                    return;
                }
            }
            if (!ethers.isHexString(hash, 32)) {
                update(key, { ...pair, state: "unconfirmed" });
                setWalletError("No transaction hash returned. Check your wallet activity before taking further action.");
                return;
            }
            window.localStorage.setItem(key, hash);
            await reconcile({ ...pair, hash }, 60);
        } catch {
            update(key, { ...pair, hash, state: "unconfirmed" });
            setWalletError("Could not save the transaction status. Check your wallet activity.");
        } finally {
            busy.current.delete(key);
        }
    }

    const pending = Object.values(status).filter(item => item?.state === "unconfirmed");
    return { status, pending, revoke, recheck, clearSettled };
}
