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
const scan = { success: true, chainId: 11155111, pairsFound: 1, verified: 1,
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
    async request({ method, params }) {
        if (method === "eth_accounts") return this.account ? [this.account] : [];
        if (method === "eth_chainId") return this.chain;
        if (method === "eth_sendTransaction") {
            this.sent.push(params[0]);
            if (this.error) throw this.error;
            return hash;
        }
        if (method === "eth_getTransactionReceipt") {
            if (this.offline) throw new Error("offline");
            return this.receipt;
        }
        if (method === "eth_call") return ethers.toBeHex(this.allowance, 32);
        assert.fail("Unexpected method " + method);
    }
}

before(async () => {
    dom = new JSDOM('<div id="root"></div>', { url: "https://example.test/" });
    globalThis.window = dom.window;
    globalThis.document = window.document;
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
        const original = wallet.request.bind(wallet);
        let reads = 0;
        wallet.request = async req => {
            if (req.method === "eth_accounts" && ++reads === 2) {
                wallet.emit(event, event === "accountsChanged" ? [address(14)] : "0x1");
            }
            return original(req);
        };
        $(".btn-revoke").click();
        await until(() => $(".toast"));
        assert.equal(wallet.sent.length, 0);
        assert.equal(wallet.listenerCount("chainChanged"), 0);
    });
}

test("a wrong network or account prevents the prompt", async () => {
    await submit();
    wallet.chain = "0x1";
    $(".btn-revoke").click();
    await until(() => $(".toast")?.textContent.includes("Sepolia"));
    wallet.chain = "0xaa36a7";
    wallet.account = address(15);
    $(".btn-revoke").click();
    await until(() => $(".toast")?.textContent.includes("scanned"));
    assert.equal(wallet.sent.length, 0);
});

test("double click sends one zero approval bound to the scanned address and Sepolia", async () => {
    await submit();
    $(".btn-revoke").click();
    $(".btn-revoke").click();
    await until(() => $(".revoked-mark"));
    assert.deepEqual(wallet.sent, [{
        chainId: "0xaa36a7", from: owner, to: asset,
        data: new ethers.Interface(["function approve(address,uint256)"]).encodeFunctionData("approve", [spender, 0n])
    }]);
    assert.equal(window.localStorage.length, 0);
});

test("an unconfirmed hash survives rescan, missing rows and reload, then resolves without a resend", async () => {
    wallet.offline = true;
    await submit();
    $(".btn-revoke").click();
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
    $(".btn-revoke").click();
    await until(() => $(".is-unconfirmed"));
    assert.ok($(".tx-link").href.endsWith(hash));
    assert.ok($(".btn-revoke").disabled);
});

test("an explicit rejection permits retry, a positive allowance is never marked revoked", async () => {
    await submit();
    wallet.error = { code: 4001 };
    $(".btn-revoke").click();
    await until(() => wallet.sent.length && !$(".btn-revoke")?.disabled);
    assert.equal(window.localStorage.length, 0);
    wallet.error = null;
    wallet.allowance = 12;
    $(".btn-revoke").click();
    await until(() => $(".is-failed"));
    assert.equal($(".revoked-mark"), null);
});

test("skipped, truncated and complete zero scans are distinct", async () => {
    for (const missing of [{ skipped: 1, verified: 0 }, { truncated: true, pairsFound: 2 }]) {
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
    assert.throws(() => readCoverage({ ...scan, chainId: 1 }));
    assert.throws(() => readCoverage({ ...scan, verified: undefined }));
    assert.throws(() => readCoverage({ ...scan, verified: 0 }));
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
    $(".btn-revoke").click();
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
        $(".btn-revoke").click();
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
    $(".btn-revoke").click();
    await until(() => $(".is-failed"));
    assert.equal(window.localStorage.length, 0);
    assert.equal($(".revoked-mark"), null);
});

test("an ambiguous submit failure is locked across reloads", async () => {
    wallet.error = { code: -32603 };
    await submit();
    $(".btn-revoke").click();
    await until(() => $(".is-unconfirmed"));
    root.unmount();
    await mount();
    await submit();
    assert.ok($(".btn-revoke").disabled);
    assert.match($(".pending-revoke").textContent, /No transaction hash/);
    assert.equal(wallet.sent.length, 1);
});
