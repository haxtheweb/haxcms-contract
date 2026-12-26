import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkContract } from "../scripts/check.mjs";

const contract = JSON.parse(
  readFileSync(new URL("../contract.json", import.meta.url)),
);

function rowsFor(t, compare, files, copies = [{ repo: "b", path: "copy" }]) {
  const root = mkdtempSync(join(tmpdir(), "haxcms-contract-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  // each repository is a checkout; what git ignores there is not compared
  for (const repo of new Set(Object.keys(files).map((f) => f.split("/")[0]))) {
    writeFileSync(join(root, repo, ".gitignore"), "SALT.txt\n");
    execFileSync("git", ["init", "--quiet"], { cwd: join(root, repo) });
  }
  const piece = {
    id: "x",
    title: "X",
    source: { repo: "a", path: "src" },
    copies,
    compare,
  };
  return checkContract({ pieces: [piece] }, root);
}

test("the same bytes are right, one changed byte is wrong", (t) => {
  assert.equal(
    rowsFor(t, "bytes", { "a/src": "1", "b/copy": "1" })[0].state,
    "right",
  );
  assert.equal(
    rowsFor(t, "bytes", { "a/src": "1", "b/copy": "2" })[0].state,
    "wrong",
  );
});

test("yaml and json compare what they say, not how they are laid out", (t) => {
  assert.equal(
    rowsFor(t, "yaml", {
      "a/src": "k: [1, 2]\n",
      "b/copy": "k:\n  - 1\n  - 2\n",
    })[0].state,
    "right",
  );
  assert.equal(
    rowsFor(t, "yaml", { "a/src": "k: 1\n", "b/copy": "k: 2\n" })[0].state,
    "wrong",
  );
  assert.equal(
    rowsFor(t, "json-folder", {
      "a/src/f": '{"a":1,"b":2}',
      "b/copy/f": '{ "b": 2, "a": 1 }',
    })[0].state,
    "right",
  );
});

test("a folder names each missing, changed and extra file", (t) => {
  const [row] = rowsFor(t, "folder", {
    "a/src/same": "1",
    "a/src/gone": "1",
    "a/src/in/changed": "1",
    "a/src/SALT.txt": "secret",
    "b/copy/same": "1",
    "b/copy/in/changed": "2",
    "b/copy/extra": "1",
  });
  assert.deepEqual(row.problems, [
    "gone is missing",
    "in/changed differs",
    "extra is not in the source",
  ]);
});

test("a copy that is not there is wrong; a repository that is not there is not checked", (t) => {
  assert.equal(
    rowsFor(t, "bytes", { "a/src": "1", "b/other": "1" })[0].state,
    "wrong",
  );
  assert.equal(rowsFor(t, "bytes", { "a/src": "1" })[0].state, "unchecked");
});

test("plugin spec copies are held to each other", (t) => {
  const copies = [
    { repo: "b", path: "spec" },
    { repo: "c", path: "spec" },
  ];
  const rows = rowsFor(
    t,
    "plugin-spec",
    { "a/src": "newer", "b/spec/f": "1", "c/spec/f": "2" },
    copies,
  );
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].problems, ["f differs"]);
});

test("contract.json names every piece once, with a source and a copy", () => {
  const ids = contract.pieces.map((piece) => piece.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const { id, source, copies } of contract.pieces) {
    assert.ok(source.repo && source.path && copies.length > 0, id);
    for (const { path } of [source, ...copies]) {
      assert.ok(!path.startsWith("/") && !path.includes(".."), id);
    }
  }
});

test("the report names what is wrong and shows it", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "haxcms-contract-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const summary = join(dir, "summary.md");
  const run = spawnSync(
    process.execPath,
    ["scripts/check.mjs", "--root", dir, "--summary", summary],
    { cwd: new URL("..", import.meta.url), encoding: "utf8" },
  );
  // nothing is checked out there, so nothing could be checked
  assert.equal(run.status, 2);
  assert.match(readFileSync(summary, "utf8"), /not checked/);
});

test("every repository the contract names has a branch to compare", () => {
  for (const { id, source, copies } of contract.pieces) {
    for (const { repo } of [source, ...copies]) {
      assert.ok(contract.branches[repo], `${id}: ${repo}`);
    }
  }
});
