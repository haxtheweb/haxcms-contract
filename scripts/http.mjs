#!/usr/bin/env node
// Does a running backend behave as HAXcms? (haxtheweb/issues#3450)
//
//   HAXCMS_PASSWORD=... node scripts/http.mjs --url <address> --user <name>
//       [--case <id>[,<id>]] [--summary <file>] [--json] [--update]
//
//   --case     run these cases only
//   --summary  add a report in Markdown to this file
//   --update   write what the backend did into the cases as what is expected,
//              to review as a change before committing it
//
// Everything goes over HTTP, so the backend can be in any language. It makes
// a site for each case and leaves it there: point this at a server made for
// testing, never at one people use.
// Exit code: 0 when every case passes, 1 when one does not, 2 when the
// backend could not be tested.
import {
  appendFileSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Backend } from "./lib/backend.mjs";
import { runCase } from "./lib/case.mjs";

const CASES = resolve(dirname(fileURLToPath(import.meta.url)), "../cases");

function report(results) {
  const failed = results.filter((one) => one.problems.length > 0);
  const lines = [
    `### HTTP cases: ${results.length - failed.length} of ${results.length} pass`,
    "",
  ];
  for (const { id, title, problems } of failed) {
    lines.push(`#### ${id}: ${title}`, "", "````text");
    lines.push(...problems.slice(0, 20), "````", "");
  }
  return lines.join("\n") + "\n";
}

async function main() {
  const { values } = parseArgs({
    options: {
      url: { type: "string" },
      user: { type: "string", default: "admin" },
      case: { type: "string" },
      summary: { type: "string" },
      json: { type: "boolean", default: false },
      update: { type: "boolean", default: false },
    },
  });
  if (!values.url || !process.env.HAXCMS_PASSWORD) {
    console.error("Give --url, --user and the password in HAXCMS_PASSWORD");
    return 2;
  }
  const only = values.case?.split(",");
  const cases = readdirSync(join(CASES, "http"))
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => JSON.parse(readFileSync(join(CASES, "http", file))))
    .filter((one) => !only || only.includes(one.id));
  if (cases.length === 0 || (only && cases.length !== only.length)) {
    console.error(`No such case: ${values.case}`);
    return 2;
  }
  const files = Object.fromEntries(
    readdirSync(join(CASES, "files")).map((file) => [
      file,
      readFileSync(join(CASES, "files", file)),
    ]),
  );
  const backend = new Backend(
    values.url,
    values.user,
    process.env.HAXCMS_PASSWORD,
  );
  try {
    await backend.signIn();
  } catch (e) {
    console.error(`${values.url} could not be tested: ${e.message}`);
    return 2;
  }
  const run = Date.now().toString(36);
  const results = [];
  for (const testCase of cases) {
    const { problems, sites } = await runCase(backend, testCase, {
      name: `contract${testCase.id.split("-")[0]}${run}`,
      files,
    });
    results.push({ id: testCase.id, title: testCase.title, problems });
    if (values.update) {
      writeFileSync(
        join(CASES, "http", `${testCase.id}.json`),
        JSON.stringify(
          { ...testCase, expect: { ...testCase.expect, ...sites } },
          null,
          2,
        ) + "\n",
      );
    }
    if (!values.json) {
      console.log(`${problems.length ? "FAIL" : "ok  "}  ${testCase.id}`);
      for (const problem of problems.slice(0, 10)) {
        console.log(`        ${problem}`);
      }
    }
  }
  if (values.json) {
    console.log(JSON.stringify(results, null, 2));
  }
  if (values.summary) {
    appendFileSync(values.summary, report(results));
  }
  const failed = results.filter((one) => one.problems.length > 0).length;
  if (!values.json) {
    console.log(`\n${results.length - failed} pass, ${failed} fail`);
  }
  return failed > 0 ? 1 : 0;
}

process.exitCode = await main();
