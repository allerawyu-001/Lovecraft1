import express from "express";
import { createServer as createViteServer } from "vite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const app = express();

// Read raw request body so Netlify Functions receive exact JSON/text payloads (mirrors Netlify 6 MB cap)
app.use("/.netlify/functions", express.raw({ type: "*/*", limit: "6mb" }));

// Proxy Netlify Functions routes to netlify/functions/*.mjs using standard Web Request/Response
app.all("/.netlify/functions/:name", async (req, res) => {
  const fnName = String(req.params.name || "").replace(/[^a-zA-Z0-9_-]/g, "");
  if (!fnName) {
    return res.status(404).json({ error: "Function not found" });
  }
  try {
    const mod = await import(`./netlify/functions/${fnName}.mjs`);
    const fn = mod.default;
    if (typeof fn !== "function") {
      return res.status(404).json({ error: `Function ${fnName} not found` });
    }

    const protocol = req.headers["x-forwarded-proto"] || req.protocol || "http";
    const host = req.headers["x-forwarded-host"] || req.headers.host || `localhost:${PORT}`;
    const url = `${protocol}://${host}${req.originalUrl}`;

    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      if (Array.isArray(value)) {
        for (const v of value) headers.append(key, v);
      } else {
        headers.set(key, value);
      }
    }

    let body;
    if (!["GET", "HEAD"].includes(req.method) && Buffer.isBuffer(req.body) && req.body.length > 0) {
      body = req.body;
    }

    const webRequest = new Request(url, {
      method: req.method,
      headers,
      body
    });

    const context = {
      ip: (req.headers["x-forwarded-for"]?.toString() || req.socket.remoteAddress || "127.0.0.1")
        .split(",")[0]
        .trim()
    };

    const webResponse = await fn(webRequest, context);
    res.status(webResponse.status);
    webResponse.headers.forEach((val, key) => {
      if (key.toLowerCase() !== "content-encoding") {
        res.setHeader(key, val);
      }
    });

    const buf = Buffer.from(await webResponse.arrayBuffer());
    return res.send(buf);
  } catch (err) {
    console.error(`[LOVECRAFT] Error in function ${fnName}:`, err);
    return res.status(500).json({ error: err?.message || "Internal server error" });
  }
});

// Clean URL rewrites mirroring netlify.toml [[redirects]]
const pages = {
  "/creator": "/creator.html",
  "/creator/": "/creator.html",
  "/journey": "/journey.html",
  "/journey/": "/journey.html"
};

app.use((req, _res, next) => {
  const [pathname] = req.url.split("?");
  if (pages[pathname]) {
    req.url = pages[pathname] + (req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "");
  }
  next();
});

async function startServer() {
  if (process.env.NODE_ENV === "production") {
    app.use(express.static(path.join(__dirname, "dist")));
    app.get("/{*splat}", (_req, res) => {
      res.status(404).send("Not found");
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true, host: "0.0.0.0", port: PORT },
      appType: "mpa"
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`LOVECRAFT server ready on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
