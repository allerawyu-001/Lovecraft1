import { resolve } from "node:path";

// Dev and `vite preview` only: mirror the Netlify rewrites so /creator and /journey work locally.
const pages = { "/creator": "/creator.html", "/creator/": "/creator.html", "/journey": "/journey.html", "/journey/": "/journey.html" };
const routes = () => (request, _response, next) => {
  const [path, query = ""] = request.url.split("?");
  if (pages[path]) request.url = pages[path] + (query ? `?${query}` : "");
  next();
};

export default {
  server: {
    host: "0.0.0.0",
    port: 3000,
    allowedHosts: true
  },
  plugins: [{
    name: "lovecraft-routes",
    configureServer(server) {
      server.middlewares.use(routes());
    },
    configurePreviewServer(server) {
      server.middlewares.use(routes());
    }
  }],
  build: {
    rollupOptions: {
      // index.html = public homepage, journey.html = private recipient journey, creator.html = dashboard
      input: { main: resolve("index.html"), journey: resolve("journey.html"), creator: resolve("creator.html") }
    }
  }
};
