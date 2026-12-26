#!/usr/bin/env node
// Run the HTTP cases on a fresh haxcms-nodejs or haxcms-php, started for the
// run and stopped after it.
//
//   node scripts/http-local.mjs --backend nodejs|php [--root <folder>]
//       [--case ...] [--summary ...] [--update]
//
//   --root  the folder holding create and the backend side by side (default:
//           the one this repository is in). create's parity harness knows how
//           to start each one from scratch, apart from any site you have.
//
// The rest goes to scripts/http.mjs, which is all another backend needs.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));

async function startNode(harness, root, work, children) {
  const child = spawn(
    process.execPath,
    [join(harness, "boot-node.cjs"), "--nodejs", join(root, "haxcms-nodejs")],
    { cwd: work, stdio: ["ignore", "pipe", "inherit"] },
  );
  children.push(child);
  let said = "";
  for await (const part of child.stdout) {
    said += part;
    const ready = /^READY (.*)\n/m.exec(said);
    if (ready) {
      // the server goes on logging; nothing here reads it
      child.stdout.resume();
      const info = JSON.parse(ready[1]);
      return {
        url: info.baseUrl,
        user: info.username,
        password: info.password,
      };
    }
  }
  throw new Error("haxcms-nodejs did not start");
}

async function startPhp(harness, root, work, children) {
  const { startPhp: start } = createRequire(import.meta.url)(
    join(harness, "php-server.cjs"),
  );
  const log = join(work, "php.log");
  const settings = {
    php: join(root, "haxcms-php"),
    "php-bin": "php",
    "php-host": "127.0.0.1",
    phpPortAuto: true,
    work,
  };
  try {
    await start(settings, log, children);
  } catch (e) {
    throw new Error(`${e.message}\n${readFileSync(log, "utf8").slice(-2000)}`);
  }
  return {
    url: settings["php-url"],
    user: settings["php-user"],
    password: settings["php-pass"],
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      backend: { type: "string" },
      root: { type: "string", default: resolve(HERE, "../..") },
      case: { type: "string" },
      summary: { type: "string" },
      update: { type: "boolean", default: false },
    },
  });
  const start = { nodejs: startNode, php: startPhp }[values.backend];
  if (!start) {
    console.error("Give --backend nodejs or --backend php");
    return 2;
  }
  const root = resolve(values.root);
  const work = mkdtempSync(join(tmpdir(), "haxcms-contract-"));
  const children = [];
  try {
    const { url, user, password } = await start(
      join(root, "create", "test", "parity"),
      root,
      work,
      children,
    );
    const args = [join(HERE, "http.mjs"), "--url", url, "--user", user];
    for (const name of ["case", "summary"]) {
      if (values[name]) {
        args.push(`--${name}`, values[name]);
      }
    }
    if (values.update) {
      args.push("--update");
    }
    const run = spawn(process.execPath, args, {
      stdio: "inherit",
      env: { ...process.env, HAXCMS_PASSWORD: password },
    });
    return await new Promise((done) =>
      run.on("close", (code) => done(code ?? 2)),
    );
  } finally {
    for (const child of children) {
      child.kill();
    }
    rmSync(work, { recursive: true, force: true });
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e.message);
    process.exit(2);
  },
);
