import { useEffect, useState } from "react";
import { CopyIcon, CheckIcon } from "./icons";

/*
Props:
value=the text to copy (a full address)
label=what the button does, read by screen readers, e.g. "Copy spender address"
filled=true for the grey round version used next to the scanned address
*/

function CopyButton({ value, label, filled = false }){
    // Phase 1: "Copied" feedback
    // copied flips to true after a successful copy; the effect flips it back after 1.5s,
    // and the cleanup cancels that timer if the button disappears first.
    const [copied, setCopied] = useState(false);
    const [manual, setManual] = useState(false);

    useEffect(() => {
        if(!copied) return;
        const timer = setTimeout(() => setCopied(false), 1500);
        return () => clearTimeout(timer);
    }, [copied]);

    async function copy(){
        try {
            await navigator.clipboard.writeText(value);
            setManual(false);
            setCopied(true);
        } catch {
            setCopied(false);
            setManual(true);
        }
    }

    return (
        <>
            <button
                type="button" className={filled ? "icon-btn is-filled" : "icon-btn"}
                onClick={copy} aria-label={copied ? "Copied" : label} title={copied ? "Copied" : label}
            >
                {copied ? <CheckIcon /> : <CopyIcon />}
            </button>
            {manual && (
                <dialog className="copy-fallback" aria-label="Copy address manually"
                    ref={dialog => {
                        if (dialog && !dialog.open) dialog.showModal();
                    }}
                    onClose={() => setManual(false)}>
                    <p role="alert">Automatic copy failed. Select and copy the full address below.</p>
                    <input aria-label="Full address" readOnly value={value} onFocus={event => event.target.select()} />
                    <form method="dialog"><button className="btn-outline btn-small">Close</button></form>
                </dialog>
            )}
        </>
    );
}

export default CopyButton;
