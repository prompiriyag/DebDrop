// Runs Vitest from the upper-case spelling of the project path.
// On Windows a lower-case drive letter ("c:\...", as some editors open the folder) makes Vitest load
// two copies of itself, and every suite fails with "Cannot read properties of undefined (reading 'config')".
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const upperDrive = (path) => path.replace(/^[a-z]:/, (drive) => drive.toUpperCase());
// Both the working directory and Vitest's own path must use the same spelling.
const cwd = upperDrive(process.cwd());
const bin = upperDrive(fileURLToPath(new URL("../node_modules/vitest/vitest.mjs", import.meta.url)));
const result = spawnSync(process.execPath, [bin, ...process.argv.slice(2)], { cwd, stdio: "inherit" });
process.exit(result.status ?? 1);
