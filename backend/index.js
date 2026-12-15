import "dotenv/config";
import { randomUUID } from "node:crypto";
import express from "express";
import cors from "cors";
import { rateLimit } from "express-rate-limit";
import { ethers } from "ethers";
import { scanWallet } from "./scan.js";
import { scanProvider } from "./rpc.js";
import { verifySepolia } from "./coverage.js";
import mock from "./list.js";

const app = express();
const rpc = process.env.RPC_URL;
const port = process.env.PORT || 3000;
const maxConcurrent = 4;
let active = 0;

// Render sends requests through Cloudflare and its own proxy.
app.set("trust proxy", 3);
app.disable("etag");
app.use(cors({ origin: (process.env.ALLOWED_ORIGINS || "http://localhost:5173,http://127.0.0.1:5173")
    .split(",").map(origin => origin.trim()) }));
app.use((req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    res.set("Referrer-Policy", "no-referrer");
    next();
});

const scanLimiter = rateLimit({
    windowMs: 60_000, limit: 5, standardHeaders: "draft-8", legacyHeaders: false,
    message: { success: false, error: "Too many scans from your connection. Try again in a minute." }
});

app.get("/approvals", (req, res) => res.json(mock));
app.get("/ready", async (req, res) => {
    try {
        await verifySepolia(scanProvider(rpc, AbortSignal.timeout(5000)));
        res.json({ ready: true });
    } catch {
        res.status(503).json({ ready: false });
    }
});

async function scan(req, res) {
    const value = req.params.address ?? req.body?.address;
    if (typeof value !== "string" || !ethers.isAddress(value)) {
        return res.status(400).json({ success: false, error: "Invalid address" });
    }
    if (active >= maxConcurrent) {
        return res.set("Retry-After", "10").status(503).json({ success: false, error: "Scanner busy. Try again in 10 seconds." });
    }
    active++;
    const requestId = randomUUID();
    const start = Date.now();
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 25_000);
    const disconnected = () => controller.abort();
    res.once("close", disconnected);
    res.set("X-Request-Id", requestId);
    try {
        const provider = scanProvider(rpc, controller.signal);
        const result = await scanWallet(ethers.getAddress(value), provider);
        if (!res.destroyed) res.json(result);
    } catch (error) {
        if (res.destroyed) return;
        const busy = error.code === 429;
        const timeout = controller.signal.aborted || error.code === "TIMEOUT";
        const reason = busy ? "rate_limit" : timeout ? "timeout" : error.code === "WRONG_CHAIN" ? "network" : "provider";
        // Never serialize the error, URL, request body, IP or address.
        console.warn({ requestId, reason, elapsedMs: Date.now() - start });
        if (busy) res.set("Retry-After", "10");
        const message = busy ? "The service is busy. Try again in 10 seconds." :
            timeout ? "The scan timed out. Try again in a minute." :
                "Could not verify Sepolia data. Please try again later.";
        res.status(busy ? 429 : 503).json({ success: false, error: message });
    } finally {
        res.off("close", disconnected);
        clearTimeout(deadline);
        controller.abort();
        active--;
    }
}

// The browser uses POST. Keep the older read-only path for existing clients.
app.post("/approvals", scanLimiter, express.json({ limit: "1kb" }), scan);
app.get("/approvals/:address", scanLimiter, scan);
app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.status === 413 ? 413 : 400).json({ success: false, error: "Invalid request" });
});

app.listen(port, () => console.log(`Running on ${port}`));
