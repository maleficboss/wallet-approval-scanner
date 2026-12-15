import { truncateAddress, formatAllowance, tokenSymbol } from "./format";
import { addressUrl, txUrl } from "./links";
import { ArrowUpRight, CheckIcon, WarningIcon } from "./icons";
import CopyButton from "./CopyButton";

/*
Props (all from Results, which gets them from App):
id=row number from the backend (1-based); passed back to onRevoke so App can find the row
token=token contract address
spender=address the wallet allowed to move this token
amount=current allowance as a string, the raw on-chain number with no decimals applied
Maximum values are classified from the raw integer.
decimals=the token's decimals, or null if the contract doesn't expose them
symbol=the token's symbol, or null if the contract doesn't expose one
status=this row's revoke progress from App, { state, hash }, or undefined if no revoke has started
onRevoke=App's handleRevoke, which sends approve(spender, 0)
*/

function ApprovalRow({ token, spender, amount, id, onRevoke, decimals, symbol, status }){
    // Phase 1: Revoke status to button
    // Reads this row's revoke state and picks the button's label, look and whether it can be clicked.
    //   no state         "Revoke", clickable
    //   awaiting-wallet  waiting for the user to confirm in the wallet (grey, spinner)
    //   confirming       transaction sent, waiting for it to be mined (grey, spinner)
    //   failed           reverted, or the allowance wasn't 0 afterwards; red, clickable to retry
    //   unconfirmed      sent, but not mined in time; locked so a second transaction isn't sent
    //   revoked          mined, and the allowance read back as 0; no button, a green mark instead
    const state = status?.state;
    const isRevoked = state === "revoked";

    let action;
    switch (state) {
        case "awaiting-wallet":
            action = { label: "Confirm in wallet…", className: "btn-revoke is-pending", disabled: true, spinner: true };
            break;
        case "confirming":
            action = { label: "Confirming…", className: "btn-revoke is-pending", disabled: true, spinner: true };
            break;
        case "failed":
            action = { label: "Failed, retry", className: "btn-revoke is-failed", disabled: false };
            break;
        case "unconfirmed":
            action = { label: "Unconfirmed", className: "btn-revoke is-unconfirmed", disabled: true };
            break;
        default:
            action = { label: "Revoke", className: "btn-revoke", disabled: false };
            break;
    }


    const isUnlimited = BigInt(amount) === (1n << 256n) - 1n;
    const possibleMax = BigInt(amount) === (1n << 96n) - 1n;
    const displaySymbol = tokenSymbol(symbol);
    const shortToken = truncateAddress(token);
    const shortSpender = truncateAddress(spender);
    const avatar = displaySymbol ? Array.from(displaySymbol)[0].toUpperCase() : "?";
    const readable = formatAllowance(amount, decimals);
    const tokenName = displaySymbol || shortToken;


    // Phase 4: Render the row
    // Four cells: asset, amount, spender, action. data-cell and data-label are for the phone
    // layout, where the CSS turns each row into a small card and prints the label above the value.
    // The explicit role attributes keep table semantics for screen readers when the CSS
    // changes how the table is displayed.
    // Hovering the asset or spender shows the full address.
    return (
        <tr role="row">
            <td data-cell="asset" role="cell">
                <div className="asset" title={token}>
                    <span className={displaySymbol ? "avatar" : "avatar is-unknown"} aria-hidden="true">{avatar}</span>
                    <div className="asset-text">
                        {displaySymbol ? (
                            <>
                                <div className="asset-name">{displaySymbol}</div>
                                <div className="asset-sub mono">{shortToken}</div>
                            </>
                        ) : (
                            <>
                                <div className="asset-name mono">{shortToken}</div>
                                <div className="asset-sub">No symbol</div>
                            </>
                        )}
                    </div>
                    <CopyButton value={token} label="Copy token address" />
                    <a className="icon-btn" href={addressUrl(token)} target="_blank" rel="noopener noreferrer"
                        aria-label="Open token on Sepolia Etherscan"><ArrowUpRight size={12} /></a>
                </div>
            </td>

            <td data-cell="amount" data-label="Approved amount" role="cell">
                {isRevoked && <span className="muted">Revoked</span>}
                {!isRevoked && <>
                    {(isUnlimited || possibleMax) && (
                        <span className="pill-unlimited"><WarningIcon size={12} />
                            {isUnlimited ? "Unlimited" : "Possible 96-bit maximum"}
                        </span>
                    )}
                    <span className="amount">
                        {readable ?? amount}{readable && displaySymbol && <span className="amount-unit"> {displaySymbol}</span>}
                    </span>
                    {readable === null && <div className="asset-sub">Raw units, decimals unknown</div>}
                </>}
            </td>

            <td data-cell="spender" data-label="Approved spender" role="cell">
                <div className="spender">
                    <span className="mono" title={spender}>{shortSpender}</span>
                    <CopyButton value={spender} label="Copy spender address" />
                    <a
                        className="icon-btn" href={addressUrl(spender)} target="_blank" rel="noopener noreferrer"
                        aria-label="Open spender on Sepolia Etherscan" title="Open on Sepolia Etherscan"
                    >
                        <ArrowUpRight size={12} />
                    </a>
                </div>
            </td>

            <td data-cell="action" role="cell">
                <div className="action">
                    {isRevoked ? (
                        <span className="revoked-mark"><CheckIcon size={13} /> Revoked</span>
                    ) : (
                        <button
                            type="button" className={action.className} disabled={action.disabled}
                            onClick={() => onRevoke(id)}
                            aria-label={`${action.label} ${tokenName} approval for spender ${shortSpender}`}
                            title={state === "unconfirmed"
                                ? "Check the pending transaction above before trying again."
                                : undefined}
                        >
                            {action.spinner && <span className="spinner" aria-hidden="true" />}
                            {action.label}
                        </button>
                    )}

                    {status?.hash && (
                        <a className="tx-link" href={txUrl(status.hash)} target="_blank" rel="noopener noreferrer">
                            View tx <ArrowUpRight size={10} />
                        </a>
                    )}
                </div>
            </td>
        </tr>
    );
}

export default ApprovalRow;
