import { approvalKey } from "./pending";
import { useRevokes } from "./useRevokes";
import { readCoverage } from "./coverage";
import { formatAgo, truncateAddress } from "./format";
import { REPO_URL, X_URL, txUrl } from "./links";
import { ArrowDown } from "./icons";
import Logo from "./Logo";
import Nav from "./Nav";
import ScanForm from "./ScanForm";
import Stage from "./Stage";
import RevokeReview from "./RevokeReview";
import Results from "./Results";
import About from "./About";
import Footer from "./Footer";
import Toast from "./Toast";
import { useEffect, useRef, useState } from "react";
import { ethers } from "ethers";

// backend base URL: localhost in development, the deployed backend in production
const API_URL = import.meta.env.VITE_API_URL;

function App(){
    // Phase 2: State
    // Everything the page has to remember between renders, in three groups:
    // the scan itself, the "Last scanned" timer, and the wallet and revoke flow.
    // scan: results, what is typed in the field, and the loading / error / searched flags
    const [revoke, setRevoke] = useState([]);
    const [paste, setPasted] = useState("");
    const [loading, setLoading] = useState(false);
    // true once a scan has run past 5s, usually because the free-tier server is waking up
    const [slow, setSlow] = useState(false);
    const [error, setError] = useState(null);
    // scanInfo: what the last scan couldn't cover (truncated list, skipped tokens), shown under the table
    const [scanInfo, setScanInfo] = useState(null);
    // true once a scan of the current field value has succeeded; false again when the field changes
    const [searched, setSearched] = useState(false);

    // timer: seconds since the last successful scan
    const [timer, setTimer] = useState(0)

    const [review, setReview] = useState(null);
    const request = useRef(null);
    useEffect(() => () => request.current?.abort(), []);

    // Timestamp of the latest completed scan.
    const [lastScan, setLastScan] = useState(0);

    // wallet and revoke flow
    // scannedAddress: checksummed address of the last successful scan; only this wallet may revoke
    // account: the connected wallet's address, set by connectWallet and the accountsChanged listener; shown on the Connect button.
    // transactions keeps pending revokes separate from scan results.
    // walletError: wallet problems, kept apart from error so they don't hide the results
    const [scannedAddress, setScannedAddress] = useState("");
    const [account, setAccount] = useState(null);
    const [walletError, setWalletError] = useState("");
    const [connecting, setConnecting] = useState(false);
    const transactions = useRevokes(setWalletError);

    // Phase 3: Values worked out from state
    // Recalculated on every render instead of being stored, so they can never go stale.

    // isValid: the field holds a valid eth address (same check runScan() uses)
    // canScan: the Scan button is clickable only for a valid address, and not mid-scan.
    // showHint: the field has text that isn't a valid address. The button is disabled then and
    // Enter doesn't submit, so runScan()'s own error can't appear; this hint tells the user why.
    const isValid = ethers.isAddress(paste);
    const canScan = isValid && !loading;
    const showHint = paste !== "" && !isValid;

    const sameOwner = isValid && ethers.getAddress(paste) === scannedAddress;
    const openCount = revoke.filter(row => statusFor(row)?.state !== "revoked").length;
    let phase = "idle";
    if(loading) phase = "loading";
    else if(error) phase = "error";
    else if(lastScan > 0 && sameOwner && searched) phase = "results";
    const hasResults = phase === "results";



    // Phase 5: Typing in the wallet field
    // Keeps the input controlled and resets "searched", so the disc goes back to
    // "Ready to scan" for a new address.
    function handleInputChange(e){
        // take what was typed and store it as the field's value
        const {value} = e.target;
        setPasted(value);
        setError(null);
        setReview(null);
        setLastScan(0);
        setRevoke([]);
        setScanInfo(null);
        setSearched(false);
    }

    // Phase 6: Scan the wallet
    // handleSubmit runs when the form is submitted and scans what is in the field.
    // "Scan again" calls runScan with the address already scanned, so it can't pick up
    // a half-edited field. runScan clears the last result, rejects an invalid
    // address before any request is sent, then calls the backend.
    // On success, keep pending revokes and reset only settled rows and the timer.
    // On failure it shows the backend's message. finally always turns loading off.
    function handleSubmit(e){
        e.preventDefault();
        runScan(paste);
    }

    function scanAgain(){
        setPasted(scannedAddress);
        runScan(scannedAddress);
    }

    async function runScan(address){
        // clear old data states
        setError(null);
        setRevoke([]);
        setSearched(false);

        // check if it is a valid eth address. The disabled button already stops this case,
        // so this is a backstop in case the form is ever submitted another way
        if(!ethers.isAddress(address)){
            setError("This is not a valid Eth address, the wallet must start with prefix '0x'!");
            return;
        }

        if (request.current) return;
        const controller = new AbortController();
        request.current = controller;
        const deadline = setTimeout(() => controller.abort("timeout"), 75000);
        setLoading(true);
        const slowTimer = setTimeout(() => setSlow(true), 5000);

        try{
            const owner = ethers.getAddress(address);
            const res = await fetch(`${API_URL}/approvals`, {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ address: owner }), signal: controller.signal,
                referrerPolicy: "no-referrer", cache: "no-store"
            });
            const parsed = await res.json();
            controller.signal.throwIfAborted();
            // res.ok: the backend answered with a 2xx status
            if(res.ok){
                let coverage;
                try {
                    coverage = readCoverage(parsed, owner);
                } catch {
                    setError("Could not verify the Sepolia scan or its coverage. Please scan again.");
                    return;
                }
                setRevoke(parsed.data);
                setScanInfo(coverage);
                transactions.clearSettled();
                setScannedAddress(ethers.getAddress(address));
                setTimer(0);
                setLastScan(Date.now());
                setSearched(true);
            }else{
                // 400 invalid address, 429 busy or 500 failure: show the backend's message
                setError(typeof parsed?.error === "string" ? parsed.error : "Unable to get blockchain history.");
            }
        }
        catch{
            // the request never got an answer, or the answer wasn't JSON
            setError(controller.signal.reason === "cancelled" ? "Scan cancelled." :
                controller.signal.aborted ? "Scan timed out. Try again." : "Could not reach the scanner. Try again.");
        } finally{
            clearTimeout(deadline);
            request.current = null;
            setLoading(false);
            clearTimeout(slowTimer);
            setSlow(false);
        }
    }

    
    // Phase 7: Connect the wallet
    // eth_requestAccounts opens the wallet's connect prompt. The first account (checksummed)
    // is stored and shown on the Connect button. Cancelling the prompt gives ACTION_REJECTED.

    async function connectWallet(){
        setWalletError("");

        if(!window.ethereum) {
            setWalletError("No browser wallet found. Install one, such as MetaMask.");
            return;
        }
        setConnecting(true);

        try{
            const browserProvider = new ethers.BrowserProvider(window.ethereum);
            const  accounts = await browserProvider.send("eth_requestAccounts", []);

            if(accounts && accounts.length > 0){
                const normalised = ethers.getAddress(accounts[0]);
                setAccount(normalised);
            }

        }catch(error){

            if(error.code === "ACTION_REJECTED"){
                setWalletError("Connection was cancelled.");
            }else{
                setWalletError("Couldn't connect to your wallet. Try again.");
            }
        }finally{
            setConnecting(false);
        }
    }

    // Phase 8: Follow wallet changes
    // Listens for the user switching account in the wallet and updates state.
    // An empty account list means the wallet was disconnected or locked.
    // On load, eth_accounts (no prompt) restores an account the site is already authorized for.
    // The cleanup removes the listener when App unmounts.
    
    useEffect(() => {
        if(!window.ethereum) return;

        function accountsChanged(accounts){

            if(!accounts || accounts.length === 0){
                setAccount(null);
            }else{
                const normalised = ethers.getAddress(accounts[0]);
                setAccount(normalised);
            }
        }

        window.ethereum.on("accountsChanged", accountsChanged);

        window.ethereum.request({method: "eth_accounts"})
            .then(accountsChanged)
            .catch(() => {});

        return () => {
            window.ethereum.removeListener("accountsChanged", accountsChanged);
        }

    }, []);

    function pairFor(row) {
        return { owner: scannedAddress, asset: row.token, spender: row.spender };
    }

    function statusFor(row) {
        return transactions.status[approvalKey(pairFor(row))];
    }

    function handleRevoke(id) {
        const row = revoke.find(item => item.id === id);
        if (row) setReview({ ...pairFor(row), amount: row.amount, decimals: row.decimals });
    }

    function confirmRevoke() {
        if (!review || review.owner !== scannedAddress || !hasResults) return;
        setReview(null);
        return transactions.revoke(review);
    }

    // Phase 10: "Last scanned" timer
    // Does nothing until the first successful scan. Each new success changes lastScan,
    // which clears the old interval and starts a fresh one that counts up every second.
    useEffect(() => {
        if(lastScan === 0) return;
        const interval = setInterval(() => {
            setTimer(Math.max(0, Math.floor((Date.now() - lastScan) / 1000)));
        }, 1000);

        return () =>{
         clearInterval(interval);}
    }, [lastScan]);


    // Render
    // Nav, then the hero: copy and form on the left, the disc and the three steps on the right.
    // Once a scan succeeds, the Open approvals section appears under the hero. How it works, Limits and the footer
    // are always there. Wallet problems show in a toast fixed to the bottom of the screen.
    return (
        <div className="page">
            <div className="container">
                <Nav account={account} connecting={connecting} onConnect={connectWallet} />

                <main>
                    <section className="hero" id="scan" aria-labelledby="hero-title">
                        <div className="hero-copy">
                            <p className="eyebrow">
                                <Logo size={18} /> <strong>NAC</strong> Approval scanner by maleficboss
                            </p>
                            <h1 id="hero-title">Check your approvals</h1>
                            <p className="lede">
                                Paste an Ethereum Sepolia address to list the token approvals it gave in the
                                last hour. Only connect when you intend to revoke.
                            </p>

                            <ScanForm
                                value={paste} onChange={handleInputChange} onSubmit={handleSubmit}
                                loading={loading} canScan={canScan} showHint={showHint} error={error}
                            />

                            {loading && <button type="button" className="btn-outline btn-small cancel-scan"
                                onClick={() => request.current?.abort("cancelled")}>Cancel scan</button>}

                            <div className="hero-meta">
                                <a className="btn-outline" href="#how-it-works">How it works</a>
                                <span className="meta-note">Testnet only · about one hour of history</span>
                            </div>

                            <div className="icon-links">
                                <a className="icon-link" href={hasResults ? "#open-approvals" : "#how-it-works"} aria-label="Scroll down">
                                    <ArrowDown />
                                </a>
                                <a className="icon-link" href={REPO_URL} target="_blank" rel="noopener noreferrer" aria-label="Source on GitHub">GH</a>
                                <a className="icon-link" href={X_URL} target="_blank" rel="noopener noreferrer" aria-label="maleficboss on X">X</a>
                            </div>
                        </div>

                        <Stage
                            phase={phase} slow={slow} ready={isValid && !searched}
                            total={openCount} incomplete={scanInfo?.complete === false}
                        />
                    </section>

                    {transactions.pending.map(entry => (
                        <div className="notice pending-revoke" key={approvalKey(entry)} role="status">
                            <span>
                                Unconfirmed revoke for {truncateAddress(entry.owner)} on Sepolia.
                                {" "}Token {truncateAddress(entry.asset)}, spender {truncateAddress(entry.spender)}.
                                {!entry.hash && " Check your wallet activity. No transaction hash is available."}
                            </span>
                            {entry.hash && <>
                                <a href={txUrl(entry.hash)} target="_blank" rel="noopener noreferrer">View transaction</a>
                                <button type="button" className="btn-outline btn-small"
                                    onClick={() => transactions.recheck(entry)}>Check status</button>
                            </>}
                        </div>
                    ))}

                    {hasResults && (
                        <Results
                            scannedAddress={scannedAddress} rows={revoke} openCount={openCount} statusFor={statusFor}
                            onRevoke={handleRevoke} onScanAgain={scanAgain} scanning={loading}
                            lastScanned={formatAgo(timer)} scanInfo={scanInfo}
                        />
                    )}

                    {review && <RevokeReview pair={review} onConfirm={confirmRevoke} onCancel={() => setReview(null)} />}
                    <About />
                </main>

                <Footer />
            </div>

            {walletError && <Toast message={walletError} onDismiss={() => setWalletError("")} />}
        </div>
    );
}

export default App;
