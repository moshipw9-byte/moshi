// Placeholder client build until milestone 3: copies client/index.html to dist/client.
import { mkdirSync, copyFileSync } from "node:fs";
mkdirSync("dist/client", { recursive: true });
copyFileSync("client/index.html", "dist/client/index.html");
