import test from "node:test";
import assert from "node:assert/strict";
import { scanResult, verifySepolia, isContractRevert } from "../coverage.js";

test("the RPC is rechecked for every scan", async () => {
    let chain = "0xaa36a7";
    const rpc = { send: async method => {
        assert.equal(method, "eth_chainId");
        return chain;
    }};
    await verifySepolia(rpc);
    chain = "0x1";
    await assert.rejects(verifySepolia(rpc), { code: "WRONG_CHAIN" });
});

test("only a completely checked window can return a clean zero", () => {
    assert.equal(scanResult([], 0, 0, 0).complete, true);
    assert.equal(scanResult([], 2, 2, 0).complete, true);
    const skipped = scanResult([], 1, 1, 1);
    assert.equal(skipped.complete, false);
    assert.equal(skipped.verified, 0);
    const partial = scanResult([{ amount: "3" }], 301, 300, 2);
    assert.equal(partial.verified, 298);
    assert.equal(partial.truncated, true);
    assert.equal(partial.complete, false);
});

test("fallback reads distinguish a wrapped provider failure from a contract revert", () => {
    const error = { code: "CALL_EXCEPTION", data: null, info: { error: { code: -32603 } } };
    assert.equal(isContractRevert(error), false);
    assert.equal(isContractRevert({ ...error, data: "0x" }), true);
    assert.equal(isContractRevert({ code: "TIMEOUT" }), false);
});
