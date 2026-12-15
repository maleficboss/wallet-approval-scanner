// A scan owns its cancellation signal. This also cancels response downloads
// and any fallback workers if the browser disconnects or the deadline expires.
export function scanProvider(url, signal) {
    let id = 0;
    return {
        async send(method, params) {
            const requestId = ++id;
            const timeout = AbortSignal.timeout(10_000);
            const requestSignal = AbortSignal.any([signal, timeout]);
            try {
                requestSignal.throwIfAborted();
                const response = await fetch(url, {
                    method: "POST", headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
                    signal: requestSignal, redirect: "error"
                });
                if (!response.ok) {
                    await response.body?.cancel();
                    throw Object.assign(new Error("RPC unavailable"), { code: response.status });
                }
                const bytes = [];
                let size = 0;
                const reader = response.body.getReader();
                while (true) {
                    const part = await reader.read();
                    if (part.done) break;
                    size += part.value.byteLength;
                    if (size > 4 * 1024 * 1024) {
                        await reader.cancel();
                        throw new Error("RPC response too large");
                    }
                    bytes.push(part.value);
                }
                const reply = JSON.parse(Buffer.concat(bytes).toString("utf8"));
                if (reply.id !== requestId || reply.jsonrpc !== "2.0") throw new Error("Unexpected RPC response");
                if (reply.error) {
                    const reverted = method === "eth_call" && (reply.error.code === 3 ||
                        /execution reverted/i.test(reply.error.message));
                    throw Object.assign(new Error("RPC request failed"), {
                        code: reply.error.code === 429 ? 429 : reverted ? "CALL_EXCEPTION" : "RPC_ERROR",
                        data: reverted ? reply.error.data ?? "0x" : null
                    });
                }
                if (reply.result == null) throw new Error("RPC result missing");
                return reply.result;
            } catch (error) {
                if (timeout.aborted) throw Object.assign(new Error("Provider timed out"), { code: "TIMEOUT" });
                throw error;
            }
        }
    };
}
