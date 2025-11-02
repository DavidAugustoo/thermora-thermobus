import { existsSync, readFileSync } from "fs";
import path from "path";

const ENV_FILENAMES = [".env.local", ".env"];

(function loadEnvironment() {
  const loaded = new Set<string>();
  for (const name of ENV_FILENAMES) {
    const filePath = findFileUpwards(name);
    if (!filePath || loaded.has(filePath)) {
      continue;
    }
    try {
      applyEnvFile(filePath);
      loaded.add(filePath);
    } catch (err) {
      console.warn(`Failed to load env file ${filePath}:`, err);
    }
  }
})();

function findFileUpwards(filename: string): string | undefined {
  let current = process.cwd();
  // avoid infinite loop on root
  while (true) {
    const candidate = path.join(current, filename);
    if (existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

function applyEnvFile(filePath: string): void {
  const content = readFileSync(filePath, "utf8");
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const parsed = parseLine(line);
    if (!parsed) {
      continue;
    }
    const [key, value] = parsed;
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function parseLine(line: string): [string, string] | undefined {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) {
    return undefined;
  }
  const exportPrefix = "export ";
  const withoutExport = trimmed.startsWith(exportPrefix)
    ? trimmed.slice(exportPrefix.length)
    : trimmed;
  const eqIndex = withoutExport.indexOf("=");
  if (eqIndex === -1) {
    return undefined;
  }
  const key = withoutExport.slice(0, eqIndex).trim();
  let value = withoutExport.slice(eqIndex + 1).trim();
  if (!key) {
    return undefined;
  }
  if (value.startsWith("\"") && value.endsWith("\"")) {
    value = value.slice(1, -1).replace(/\\n/g, "\n");
  } else if (value.startsWith("'") && value.endsWith("'")) {
    value = value.slice(1, -1);
  }
  return [key, value];
}
