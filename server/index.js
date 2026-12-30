// Server entry. Hostinger's Node.js hosting sets PORT; we listen on it.
import fs from "node:fs";
import { createApp } from "./app.js";
import { initPool } from "./db/sql.js";
import { cfg } from "./lib/config.js";

fs.mkdirSync(cfg().uploadsDir, { recursive: true });
initPool();
const app = createApp();
const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`Easthood Farms API listening on :${port}`));
