import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.CHECKPOINT_DB_PATH = join(mkdtempSync(join(tmpdir(), "nw-codex-db-")), "cp.sqlite");
