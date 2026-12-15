import { test, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import { createElement } from "react";
import { ethers } from "ethers";
import { readCoverage } from "../src/coverage.js";

const address = n => ethers.getAddress(ethers.toBeHex(n, 20));
const owner = address(11), asset = address(12), spender = address(13);
const hash = ethers.id("pending revoke");
const row = { id: 1, symbol: "TOK", token: asset, spender, amount: "5", decimals: 0 };
const scan = { owner, firstBlock: 700, lastBlock: 1000, observedAt: "2026-12-16T00:00:00Z", pairsLowerBound: false, success: true, chainId: 11155111, pairsFound: 1, verified: 1,
    skipped: 0, truncated: false, complete: true, data: [row] };
const receipt = { transactionHash: hash, from: owner, to: asset, status: "0x1" };
const $ = selector => document.querySelector(selector);
let dom, App, createRoot, root, wallet, response;
const oldFetch = globalThis.fetch;

async function until(predicate) {
    const deadline = Date.now() + 2500;
    while (!predicate()) {
        if (Date.now() > deadline) assert.fail("Timed out waiting for " + predicate);
        await new Promise(resolve => setTimeout(resolve, 10));
    }
}

class Wallet extends EventEmitter {
    chain = "0xaa36a7";
    account = owner;
    sent = [];
    receipt = receipt;
    allowance = 0;
    current = 5;
    hasReceipt = false;
    async request({ method, params }) {
        if (method === "eth_accounts") return this.account ? [this.account] : [];
        if (method === "eth_chainId") return this.chain;
        if (method === "eth_sendTransaction") {
            this.hasReceipt = false;
            this.sent.push(params[0]);
            if (this.error) throw this.error;
            return hash;
        }
        if (method === "eth_getTransactionReceipt") {
            if (this.offline) throw new Error("offline");
            this.hasReceipt = true;
            return this.receipt;
        }
        if (method === "eth_estimateGas") return "0x5208";
        if (method === "eth_gasPrice") return "0x3b9aca00";
        if (method === "eth_call") return ethers.toBeHex(this.hasReceipt ? this.allowance : this.current, 32);
        assert.fail("Unexpected method " + method);
    }
}

before(async () => {
    dom = new JSDOM('<div id="root"></div>', { url: "https://example.test/" });
    globalThis.window = dom.window;
    globalThis.document = window.document;
    window.HTMLDialogElement.prototype.close = function () { this.open = false; };
    window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    ({ createRoot } = await import("react-dom/client"));
    const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom" });
    try {
        App = (await vite.ssrLoadModule("/src/App.jsx")).default;
    } finally {
        await vite.close();
    }
    globalThis.fetch = async () => ({ ok: true, json: async () => response });
});

async function mount() {
    root = createRoot($("#root"));
    root.render(createElement(App));
    await until(() => $("input"));
    const input = $("#wallet");
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(input, owner);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await until(() => !$(".btn-primary").disabled);
}
async function openReview() {
    $(".btn-revoke").click();
    await until(() => $(".review .btn-primary") && !$(".review .btn-primary").disabled);
}

async function reviewAndConfirm() {
    await openReview();
    $(".review .btn-primary").click();
    await until(() => !$(".review"));
}

async function submit() {
    const previous = $(".results");
    $(".btn-primary").click();
    await until(() => $(".results") && $(".results") !== previous && !$(".btn-primary").disabled);
}
beforeEach(async () => {
    window.localStorage.clear();
    window.ethereum = wallet = new Wallet();
    response = scan;
    await mount();
});
afterEach(() => root.unmount());
after(() => {
    globalThis.fetch = oldFetch;
    dom.window.close();

});

for (const event of ["chainChanged", "accountsChanged", "disconnect"]) {
    test(event + " during preparation cancels the request even if the wallet switches back", async () => {
        await submit();
        await openReview();
        const original = wallet.request.bind(wallet);
        let reads = 0;
        wallet.request = async req => {
            if (req.method === "eth_accounts" && ++reads === 2) {
                wallet.emit(event, event === "accountsChanged" ? [address(14)] : "0x1");
            }
            return original(req);
        };
        $(".review .btn-primary").click();
        await until(() => $(".toast"));
        assert.equal(wallet.sent.length, 0);
        assert.equal(wallet.listenerCount("chainChanged"), 0);
    });
}

test("a wrong network or account prevents the prompt", async () => {
    await submit();
    wallet.chain = "0x1";
    $(".btn-revoke").click();
    await until(() => $(".review [role=alert]"));
    $(".review .btn-outline").click();
    await until(() => !$(".review"));
    wallet.chain = "0xaa36a7";
    wallet.account = address(15);
    $(".btn-revoke").click();
    await until(() => $(".review [role=alert]"));
    assert.equal(wallet.sent.length, 0);
});

test("double click sends one zero approval bound to the scanned address and Sepolia", async () => {
    await submit();
    await openReview();
    const confirm = $(".review .btn-primary");
    confirm.click();
    confirm.click();
    await until(() => $(".revoked-mark"));
    assert.equal($(".stat-value").textContent, "0");
    assert.deepEqual(wallet.sent, [{
        chainId: "0xaa36a7", from: owner, to: asset,
        data: new ethers.Interface(["function approve(address,uint256)"]).encodeFunctionData("approve", [spender, 0n])
    }]);
    assert.equal(window.localStorage.length, 0);
});

test("an unconfirmed hash survives rescan, missing rows and reload, then resolves without a resend", async () => {
    wallet.offline = true;
    await submit();
    await reviewAndConfirm();
    await until(() => $(".is-unconfirmed"));
    await submit();
    assert.ok($(".btn-revoke").disabled);
    assert.ok($(".tx-link").href.endsWith(hash));
    response = { ...scan, data: [] };
    await submit();
    assert.ok($(".pending-revoke a").href.endsWith(hash));
    root.unmount();
    await mount();
    response = scan;
    await submit();
    assert.ok($(".btn-revoke").disabled);
    wallet.offline = false;
    $(".pending-revoke button").click();
    await until(() => $(".revoked-mark"));
    assert.equal(wallet.sent.length, 1);
    assert.equal(window.localStorage.length, 0);
});

test("a provider error carrying a hash retains it, even if the receipt is unavailable", async () => {
    wallet.offline = true;
    wallet.error = { info: { sendTransactionHash: hash } };
    await submit();
    await reviewAndConfirm();
    await until(() => $(".is-unconfirmed"));
    assert.ok($(".tx-link").href.endsWith(hash));
    assert.ok($(".btn-revoke").disabled);
});

test("an explicit rejection permits retry, a positive allowance is never marked revoked", async () => {
    await submit();
    wallet.error = { code: 4001 };
    await reviewAndConfirm();
    await until(() => wallet.sent.length && !$(".btn-revoke")?.disabled);
    assert.equal(window.localStorage.length, 0);
    wallet.error = null;
    wallet.allowance = 12;
    await reviewAndConfirm();
    await until(() => $(".is-failed"));
    assert.equal($(".revoked-mark"), null);
});

test("skipped, truncated and complete zero scans are distinct", async () => {
    for (const missing of [{ skipped: 1, verified: 0 }, { truncated: true, pairsLowerBound: true, pairsFound: 2 }]) {
        response = { ...scan, ...missing, complete: false, data: [] };
        await submit();
        assert.match($(".disc-status").textContent, /Scan incomplete/);
        assert.match($(".stat-value").textContent, /Unknown/);
        assert.doesNotMatch($(".empty").textContent, /No approvals/);
        assert.ok($(".coverage-warning"));
    }
    response = { ...scan, data: [] };
    await submit();
    assert.match($(".empty").textContent, /No approvals/);
    assert.equal($(".coverage-warning"), null);
    assert.throws(() => readCoverage({ ...scan, chainId: 1 }, owner));
    assert.throws(() => readCoverage({ ...scan, verified: undefined }, owner));
    assert.throws(() => readCoverage({ ...scan, verified: 0 }, owner));
});

test("partial data keeps known approvals visible next to the coverage warning", async () => {
    response = { ...scan, pairsFound: 2, skipped: 1, complete: false };
    await submit();
    assert.match($(".coverage-warning").textContent, /Verified 1 of 2/);
    assert.ok($(".btn-revoke"));
});

test("clipboard denial provides the full selectable address and an alert", async () => {
    await submit();
    $(".scanned button").click();
    await until(() => $("dialog[open]"));
    assert.ok($("dialog [role=alert]"));
    assert.equal($("dialog input").value, owner);
    $("dialog input").focus();
    assert.equal($("dialog input").selectionEnd, owner.length);
});

test("placeholder contrast on white meets the normal-text threshold", async () => {
    const css = await readFile(new URL("../src/styles.css", import.meta.url), "utf8");
    const variable = css.match(/\.address-input::placeholder\s*\{\s*color: var\((--[\w-]+)\)/)[1];
    const hex = css.match(new RegExp(variable + ": #([a-f0-9]{6})"))[1];
    const [r,g,b] = hex.match(/../g).map(n => parseInt(n,16)/255)
        .map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
    assert.ok(1.05 / (.2126*r + .7152*g + .0722*b + .05) >= 4.5);
});

test("switching networks during a receipt check keeps the original transaction locked", async () => {
    const original = wallet.request.bind(wallet);
    wallet.request = async req => {
        if (req.method === "eth_getTransactionReceipt") {
            wallet.chain = "0x1";
            wallet.emit("chainChanged", wallet.chain);
        }
        return original(req);
    };
    await submit();
    await reviewAndConfirm();
    await until(() => $(".is-unconfirmed"));
    assert.ok($(".btn-revoke").disabled);
    assert.equal(window.localStorage.length, 1);
    assert.equal($(".revoked-mark"), null);
});

test("storage failure blocks signing without disabling scanning", async () => {
    await submit();
    const original = window.Storage.prototype.setItem;
    try {
        window.Storage.prototype.setItem = () => { throw new DOMException("Denied", "SecurityError"); };
        await reviewAndConfirm();
        await until(() => $(".toast"));
        assert.equal(wallet.sent.length, 0);
        assert.match($(".toast").textContent, /storage/);
    } finally {
        window.Storage.prototype.setItem = original;
    }
});

test("a mined revert releases the lock but never reports a successful revoke", async () => {
    wallet.receipt = { ...receipt, status: "0x0" };
    await submit();
    await reviewAndConfirm();
    await until(() => $(".is-failed"));
    assert.equal(window.localStorage.length, 0);
    assert.equal($(".revoked-mark"), null);
});

test("an ambiguous submit failure is locked across reloads", async () => {
    wallet.error = { code: -32603 };
    await submit();
    await reviewAndConfirm();
    await until(() => $(".is-unconfirmed"));
    root.unmount();
    await mount();
    await submit();
    assert.ok($(".btn-revoke").disabled);
    assert.match($(".pending-revoke").textContent, /No transaction hash/);
    assert.equal(wallet.sent.length, 1);
});

test("review shows full addresses, zero and a gas estimate, cancellation sends nothing", async () => {
    await submit();
    await openReview();
    const review = $(".review").textContent;
    for (const value of [owner, asset, spender, "New allowance0", "0.000021 Sepolia ETH"]) assert.ok(review.includes(value));
    assert.ok($(".asset a").href.endsWith(asset));
    assert.ok($('.asset button[aria-label="Copy token address"]'));
    $(".review .btn-outline").click();
    await until(() => !$(".review"));
    assert.equal(wallet.sent.length, 0);
});

test("allowance changes between review and confirmation stop signing", async () => {
    await submit();
    await openReview();
    wallet.current = 0;
    $(".review .btn-primary").click();
    await until(() => $(".toast")?.textContent.includes("Allowance changed"));
    assert.equal(wallet.sent.length, 0);
});

test("large amounts and uncommon decimals stay exact, invalid metadata falls back per row", async () => {
    const rows = [
        { amount: "9007199254740993", decimals: 0 },
        { decimals: 81 }, { decimals: 255 }, { decimals: -1, symbol: {} },
        { decimals: null }, { amount: String((1n << 96n) - 1n) }, { amount: String(ethers.MaxUint256) }
    ].map((values,i) => ({ ...row, ...values, id: i+1, token: address(50+i) }));
    response = { ...scan, pairsFound: rows.length, verified: rows.length, data: rows };
    await submit();
    const values = [...document.querySelectorAll('[data-cell="amount"]')].map(el => el.textContent);
    assert.match(values[0], /9,007,199,254,740,993/);
    assert.ok(values[1].startsWith("0." + "0".repeat(80) + "5"));
    assert.ok(values[2].startsWith("0." + "0".repeat(254) + "5"));
    assert.match(values[3], /Raw units/);
    assert.match(values[4], /Raw units/);
    assert.match(values[5], /Possible 96-bit maximum/);
    assert.doesNotMatch(values[5], /Unlimited/);
    assert.match(values[6], /Unlimited/);
});

test("editing an address removes the previous count, results and actions", async () => {
    await submit();
    const field = $("#wallet");
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(field, address(22));
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
    await until(() => !$(".results"));
    assert.equal($(".disc-count"), null);
    assert.equal($(".btn-revoke"), null);
});

test("mismatched owners, invalid block windows and unsafe rows are rejected", () => {
    for (const delta of [{ owner: spender }, { firstBlock: 1100 }, { observedAt: null },
        { data: [{ ...row, amount: "1.5" }] }, { data: [{ ...row, token: "invalid" }] }]) {
        assert.throws(() => readCoverage({ ...scan, ...delta }, owner));
    }
});

test("scans use a private request body and cancellation releases the form", async () => {
    const saved = globalThis.fetch;
    let request;
    try {
        globalThis.fetch = (url, options) => new Promise((resolve, reject) => {
            request = { url, options };
            options.signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
        $(".btn-primary").click();
        await until(() => $(".cancel-scan"));
        assert.equal(request.options.method, "POST");
        assert.equal(request.options.cache, "no-store");
        assert.ok(!request.url.includes(owner));
        assert.equal(JSON.parse(request.options.body).address, owner);
        $(".cancel-scan").click();
        await until(() => $(".field-msg")?.textContent.includes("cancelled"));
        assert.equal($(".btn-primary").disabled, false);
    } finally {
        globalThis.fetch = saved;
    }
});
