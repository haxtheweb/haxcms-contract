#!/usr/bin/env node
// Do the backends carry the contract? (haxtheweb/issues#3450)
//
//   node scripts/check.mjs [--root <folder>] [--clone] [--only <repo>]
//                          [--summary <file>] [--json]
//
//   --root     the folder holding the repositories side by side (default: the
//              one this repository is in)
//   --clone    first fetch each repository's release branch into --root, only
//              the files the contract names; a checkout already there is used
//              as it is
//   --only     report copies in this repository alone
//   --summary  add a report in Markdown, with what differs, to this file
//
// Reads contract.json. It changes no checkout. Exit code: 0 when every copy
// matches its source, 1 when one does not, 2 when it could not be checked.
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parse as parseYaml } from "yaml";

const HERE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function sorted(value) {
  if (Array.isArray(value)) {
    return value.map(sorted);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sorted(value[key])]),
    );
  }
  return value;
}

const isLink = (file) => lstatSync(file).isSymbolicLink();

const same = {
  // a link is compared by where it points, never followed
  bytes: (a, b) =>
    isLink(a) || isLink(b)
      ? isLink(a) && isLink(b) && readlinkSync(a) === readlinkSync(b)
      : readFileSync(a).equals(readFileSync(b)),
  json: (a, b) => {
    const read = (f) => JSON.stringify(sorted(JSON.parse(readFileSync(f))));
    return read(a) === read(b);
  },
  yaml: (a, b) => {
    const read = (f) =>
      JSON.stringify(sorted(parseYaml(readFileSync(f, "utf8"))));
    return read(a) === read(b);
  },
};

/**
 * The files git holds or would commit in a folder: a backend that has been
 * run keeps its own secrets and settings beside the ones it ships.
 */
function filesIn(folder) {
  return git(folder, [
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
  ])
    .split("\0")
    .filter(
      (file) =>
        file !== "" &&
        lstatSync(join(folder, file), { throwIfNoEntry: false }) !== undefined,
    )
    .sort();
}

function folderProblems(source, copy, compare) {
  const from = new Set(filesIn(source));
  const to = new Set(filesIn(copy));
  const problems = [];
  for (const file of from) {
    if (!to.has(file)) {
      problems.push(`${file} is missing`);
    } else if (!compare(join(source, file), join(copy, file))) {
      problems.push(`${file} differs`);
    }
  }
  for (const file of to) {
    if (!from.has(file)) {
      problems.push(`${file} is not in the source`);
    }
  }
  return problems;
}

const problemsBetween = {
  folder: (a, b) => folderProblems(a, b, same.bytes),
  "json-folder": (a, b) => folderProblems(a, b, same.json),
};
for (const kind of ["bytes", "json", "yaml"]) {
  problemsBetween[kind] = (a, b) => (same[kind](a, b) ? [] : ["differs"]);
}

// A release copies the plugin spec from the commit its CONTRACT.json names,
// so the copies are held to each other, not to what haxcms-plugins has since
// gained. Each backend's plugin-spec-copy workflow checks that commit.
function pluginSpecRows(piece, at) {
  const [first, ...rest] = piece.copies;
  return rest.map((copy) => ({
    copy,
    against: `${first.repo}/${first.path}`,
    problems: folderProblems(at(first), at(copy), same.bytes),
  }));
}

/** One row per copy: { id, repo, path, against, state, problems }. */
export function checkContract(contract, root) {
  const at = ({ repo, path }) => join(root, repo, path);
  const rows = [];
  for (const piece of contract.pieces) {
    const add = (copy, state, problems = [], against = "") =>
      rows.push({
        id: piece.id,
        title: piece.title,
        repo: copy.repo,
        path: copy.path,
        against: against || `${piece.source.repo}/${piece.source.path}`,
        state,
        problems,
      });
    const absent = [piece.source, ...piece.copies].filter(
      (one) => !existsSync(join(root, one.repo)),
    );
    if (absent.length > 0) {
      for (const copy of piece.copies) {
        add(copy, "unchecked", [`no checkout of ${absent[0].repo}`]);
      }
      continue;
    }
    const missing = [piece.source, ...piece.copies].filter(
      (one) => !existsSync(at(one)),
    );
    if (missing.length > 0) {
      for (const one of missing) {
        add(one, "wrong", ["is missing"]);
      }
      continue;
    }
    const compared =
      piece.compare === "plugin-spec"
        ? pluginSpecRows(piece, at)
        : piece.copies.map((copy) => ({
            copy,
            problems: problemsBetween[piece.compare](
              at(piece.source),
              at(copy),
            ),
          }));
    for (const { copy, problems, against } of compared) {
      add(copy, problems.length ? "wrong" : "right", problems, against);
    }
  }
  return rows;
}

/** Fetch what the contract names from each repository not under root yet. */
function cloneInto(contract, root) {
  const paths = new Map();
  for (const { source, copies } of contract.pieces) {
    for (const { repo, path } of [source, ...copies]) {
      paths.set(repo, [...(paths.get(repo) || []), path]);
    }
  }
  mkdirSync(root, { recursive: true });
  for (const [repo, wanted] of paths) {
    if (existsSync(join(root, repo))) {
      continue;
    }
    git(root, [
      "clone",
      "--quiet",
      "--depth=1",
      "--filter=blob:none",
      "--no-checkout",
      `--branch=${contract.branches[repo]}`,
      `https://github.com/haxtheweb/${repo}.git`,
      repo,
    ]);
    const patterns = wanted.map((path) => (path === "." ? "/*" : `/${path}`));
    git(join(root, repo), ["sparse-checkout", "set", "--no-cone", ...patterns]);
    git(join(root, repo), ["checkout", "--quiet"]);
  }
}

/** The start of the difference between two paths, for a person to read. */
function difference(root, from, to) {
  const found = spawnSync(
    "git",
    ["diff", "--no-index", "--no-ext-diff", "--no-color", "--", from, to],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return (found.stdout || "").split("\n").slice(0, 200).join("\n");
}

function report(contract, rows, root) {
  const lines = ["### HAXcms contract", ""];
  for (const repo of Object.keys(contract.branches)) {
    if (existsSync(join(root, repo))) {
      const commit = git(join(root, repo), ["rev-parse", "HEAD"]).trim();
      lines.push(
        `- [${repo}](https://github.com/haxtheweb/${repo}/commit/${commit}) at \`${commit.slice(0, 9)}\``,
      );
    }
  }
  const word = {
    right: "matches",
    wrong: "**differs**",
    unchecked: "not checked",
  };
  lines.push("", "| Piece | Copy | Result |", "| --- | --- | --- |");
  for (const row of rows) {
    lines.push(`| ${row.title} | ${row.repo} | ${word[row.state]} |`);
  }
  for (const row of rows.filter((one) => one.state !== "right")) {
    lines.push("", `#### ${row.title} (${row.repo})`, "");
    lines.push(`\`${row.path}\` should match \`${row.against}\`.`, "");
    lines.push(...row.problems.slice(0, 20).map((one) => `- ${one}`));
    if (row.state === "wrong") {
      const diff = difference(root, `${row.repo}/${row.path}`, row.against);
      lines.push("", "````diff", diff, "````");
    }
  }
  return lines.join("\n") + "\n";
}

function main() {
  const { values } = parseArgs({
    options: {
      root: { type: "string", default: resolve(HERE, "..") },
      clone: { type: "boolean", default: false },
      only: { type: "string" },
      summary: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const contract = JSON.parse(readFileSync(join(HERE, "contract.json")));
  const root = resolve(values.root);
  if (values.clone) {
    cloneInto(contract, root);
  }
  const rows = checkContract(contract, root).filter(
    (row) => !values.only || row.repo === values.only,
  );
  if (values.summary) {
    appendFileSync(values.summary, report(contract, rows, root));
  }
  if (values.json) {
    console.log(JSON.stringify(rows, null, 2));
  } else {
    const mark = { right: "ok", wrong: "WRONG", unchecked: "?" };
    for (const row of rows) {
      console.log(`${mark[row.state].padEnd(6)}${row.title} (${row.repo})`);
      for (const problem of row.problems.slice(0, 20)) {
        console.log(`      ${row.path}: ${problem}`);
      }
      if (row.state === "wrong") {
        console.log(`      should match ${row.against}`);
      }
    }
  }
  const count = (state) => rows.filter((row) => row.state === state).length;
  if (!values.json) {
    console.log(
      `\n${count("right")} right, ${count("wrong")} wrong, ${count("unchecked")} not checked`,
    );
  }
  if (count("wrong") > 0) {
    return 1;
  }
  return rows.length === 0 || count("unchecked") > 0 ? 2 : 0;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}
