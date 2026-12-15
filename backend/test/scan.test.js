import test from "node:test";
import assert from "node:assert/strict";
import { ethers } from "ethers";
import { scanWallet, readMany } from "../scan.js";
import { scanProvider } from "../rpc.js";

const addr = n => ethers.getAddress(ethers.toBeHex(n, 20));
const owner = addr(10), asset = addr(11);
const mc = new ethers.Interface([
    "function aggregate3((address target,bool allowFailure,bytes callData)[] calls) view returns ((bool success,bytes returnData)[])"
]);
const event = n => ({ address: asset, topics: [ethers.id("Approval(address,address,uint256)"),
    ethers.zeroPadValue(owner, 32), ethers.zeroPadValue(addr(n), 32)] });

function fixture(logs, amount = 10n) {
    const windows = [], blocks = [];
    return { windows, blocks, async send(method, params) {
        if (method === "eth_chainId") return "0xaa36a7";
        if (method === "eth_blockNumber") return "0x3e8";
        if (method === "eth_getLogs") {
            windows.push([Number(params[0].fromBlock), Number(params[0].toBlock)]);
            return windows.length === 1 ? logs : [];
        }
        assert.equal(method, "eth_call");
        blocks.push(params[1]);
        const [calls] = mc.decodeFunctionData("aggregate3", params[0].data);
        const answers = calls.map(({ callData }) => {
            if (callData === "0x313ce567") return [true, ethers.toBeHex(81, 32)];
            if (callData === "0x95d89b41") return [false, "0x"];
            return [true, ethers.toBeHex(amount, 32)];
        });
        return mc.encodeFunctionResult("aggregate3", [answers]);
    }};
}

test("pinned reads, inclusive window, deduplication, optional metadata and NFT exclusion", async () => {
    const nft = event(2);
    nft.topics.push(ethers.toBeHex(42, 32));
    const provider = fixture([event(1), event(1), nft], (1n << 96n) - 1n);
    const result = await scanWallet(owner, provider);
    assert.equal(result.firstBlock, 700);
    assert.equal(result.lastBlock, 1000);
    assert.ok(Number.isFinite(Date.parse(result.observedAt)));
    assert.equal(result.owner, owner);
    assert.equal(result.verified, 1);
    assert.equal(result.data[0].isUnlimited, false);
    assert.equal(result.data[0].possibleMax96, true);
    assert.equal(result.data[0].decimals, 81);
    assert.equal(result.data[0].symbol, null);
    assert.deepEqual(provider.blocks, ["0x3e8"]);
    assert.equal(provider.windows.length, 31);
    const covered = provider.windows.flatMap(([from, to]) => Array.from({ length: to - from + 1 }, (_, i) => from+i));
    assert.deepEqual(covered.sort((a,b) => a-b), Array.from({length:301}, (_,i) => 700+i));
});

test("stop discovery with a lower bound after the first extra pair", async () => {
    const provider = fixture(Array.from({length: 340}, (_,i) => event(i+1)), ethers.MaxUint256);
    const result = await scanWallet(owner, provider);
    assert.equal(provider.windows.length, 1);
    assert.equal(result.firstBlock, 991);
    assert.equal(result.pairsFound, 301);
    assert.equal(result.pairsLowerBound, true);
    assert.equal(result.complete, false);
    assert.equal(result.verified, 300);
    assert.ok(result.data.every(row => row.isUnlimited));
    assert.deepEqual(provider.blocks, Array(4).fill("0x3e8"));
});

test("fallback reads only retry the unfinished batch at the same block", async () => {
    const calls = [];
    const provider = { async send(method, [tx, block]) {
        assert.equal(block, "0x3e8");
        calls.push(tx.to);
        if (calls.length === 1) return mc.encodeFunctionResult("aggregate3", [Array(100).fill([true,"0x01"])]);
        if (calls.length === 2) throw Object.assign(new Error(), {code:"CALL_EXCEPTION", data:"0x"});
        return "0x02";
    }};
    const answers = await readMany(provider, "0x3e8", Array.from({length: 102}, (_, i) => ({ target: addr(i+1), callData:"0x12" })));
    assert.equal(calls.length, 4);
    assert.deepEqual(calls.slice(2), [addr(101),addr(102)]);
    assert.equal(answers[99].returnData, "0x01");
    assert.equal(answers[100].returnData, "0x02");
});

test("abort cancels a running RPC fetch and prevents new work", async t => {
    const control = new AbortController();
    const transport = t.mock.method(globalThis, "fetch", (url, {signal}) => new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
    }));
    const provider = scanProvider("https://example.test", control.signal);
    const running = provider.send("eth_chainId", []);
    control.abort();
    await assert.rejects(running, {name:"AbortError"});
    await assert.rejects(provider.send("eth_chainId", []), {name:"AbortError"});
    assert.equal(transport.mock.calls.length, 1);
});

test("provider error bodies never reach the caller", async t => {
    t.mock.method(globalThis, "fetch", async () => Response.json({
        jsonrpc:"2.0", id:1, error:{code:-32603, message:"private provider details"}
    }));
    const provider = scanProvider("https://example.test", new AbortController().signal);
    await assert.rejects(provider.send("eth_chainId", []), {message:"RPC request failed",code:"RPC_ERROR"});
});
