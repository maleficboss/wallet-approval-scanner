import { useEffect, useRef, useState } from "react";
import { prepareRevoke } from "./chain";
import { formatAllowance } from "./format";

export default function RevokeReview({ pair, onCancel, onConfirm }) {
    const dialog = useRef(null);
    const [fee, setFee] = useState("");
    const [error, setError] = useState("");

    useEffect(() => {
        let active = true;
        const node = dialog.current;
        node.showModal();
        prepareRevoke(window.ethereum, pair)
            .then(value => { if (active) setFee(value); })
            .catch(() => {
                if (active) setError("Check the scanned account and Sepolia network, then scan again. The allowance or fee could not be verified.");
            });
        return () => { active = false; node.close(); };
    }, [pair]);

    return (
        <dialog ref={dialog} className="review" aria-labelledby="review-title" onCancel={onCancel}>
            <h2 id="review-title">Review revoke</h2>
            <p>Ethereum Sepolia · ERC-20</p>
            <dl>
                <dt>Owner</dt><dd>{pair.owner}</dd>
                <dt>Token contract</dt><dd>{pair.asset}</dd>
                <dt>Spender</dt><dd>{pair.spender}</dd>
                <dt>Current allowance</dt>
                <dd>{formatAllowance(pair.amount, pair.decimals) ?? pair.amount + " raw units"}</dd>
                <dt>New allowance</dt><dd>0</dd>
                <dt>Estimated network fee</dt>
                <dd aria-live="polite">{fee ? fee + " Sepolia ETH" : error ? "Unavailable" : "Checking…"}</dd>
            </dl>
            {error ? <p role="alert">{error}</p> : <p>Check the final fee and contract in your wallet before signing.</p>}
            <div className="review-actions">
                <button type="button" className="btn-outline btn-small" onClick={onCancel}>Cancel</button>
                <button type="button" className="btn-primary" disabled={!fee} onClick={onConfirm}>Continue to wallet</button>
            </div>
        </dialog>
    );
}
