import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { Backend, parseSettings } from "../scripts/lib/backend.mjs";
import { at, filled, runCase } from "../scripts/lib/case.mjs";
import { differences, renamed } from "../scripts/lib/site.mjs";
import { zipEntries } from "../scripts/lib/zip.mjs";

// the least a server can do and still be asked: one site, pages can be added.
// `fault` makes it wrong in one way, which a case has to notice
let fault = "";
let server;
let backend;

before(async () => {
  let site = null;
  server = createServer(async (request, response) => {
    let sent = "";
    for await (const part of request) {
      sent += part;
    }
    const send = (status, body) => {
      response.statusCode = status;
      response.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    const { method } = request;
    const url = request.url;
    if (url.endsWith("/session/login")) {
      const { password } = JSON.parse(sent);
      return password === "right" ? send(200, { jwt: "j" }) : send(403, {});
    }
    if (url.endsWith("/connection-settings")) {
      return send(
        200,
        `window.other = {};\nwindow.appSettings ={"userToken":"u","siteToken":"s","siteApiBasePath":"/at/${site?.name}/x/api"};`,
      );
    }
    if (method === "POST" && url === "/system/api/v1/sites") {
      site = {
        name: JSON.parse(sent).site.name,
        pages: { "id-home": "<p>Hi</p>" },
        titles: { "id-home": "Home" },
      };
      return send(200, { data: { metadata: { site: { name: site.name } } } });
    }
    if (method === "POST" && url.endsWith("/v1/items")) {
      if (request.headers["x-haxcms-site-token"] !== "s") {
        return send(403, {});
      }
      const { title, contents } = JSON.parse(sent).node;
      if (!title) {
        return send(fault === "accepts" ? 200 : 400, { data: {} });
      }
      const id = `id-${Math.random()}`;
      site.titles[id] = title;
      site.pages[id] = fault === "content" ? `${contents} ` : contents;
      return send(200, { data: { id } });
    }
    if (url.endsWith("/site.json")) {
      const items = Object.entries(site.titles).map(([id, title]) => ({
        id,
        title,
        location: `pages/${id}/index.html`,
        metadata: { created: Date.now() },
      }));
      return send(200, {
        id: "random",
        title: site.name,
        location: `/at/${site.name}/index.html`,
        items: fault === "order" ? items.reverse() : items,
      });
    }
    const page = /\/pages\/([^/]+)\//.exec(url);
    return page ? send(200, site.pages[page[1]]) : send(404, "");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  backend = new Backend(
    `http://127.0.0.1:${server.address().port}`,
    "admin",
    "right",
  );
  await backend.signIn();
});
after(() => server.close());

const page = (id, title) => ({
  id,
  title,
  location: `pages/${id}/index.html`,
  metadata: {},
});
const testCase = {
  id: "x",
  steps: [
    {
      does: "add a page",
      method: "POST",
      path: "/v1/items",
      body: { node: { title: "One", contents: "<p>1</p>" } },
      keep: { L1: "/data/id" },
    },
    {
      does: "add a page with no title",
      method: "POST",
      path: "/v1/items",
      body: { node: {} },
      expect: { status: 400 },
    },
  ],
  expect: {
    SITE: {
      site: { id: "SITE_ID", title: "SITE", location: "SITES/SITE/index.html" },
      order: ["L0", "L1"],
      items: { L0: page("L0", "Home"), L1: page("L1", "One") },
      pages: { L0: "<p>Hi</p>", L1: "<p>1</p>" },
    },
  },
};
const run = async (as, one = testCase) => {
  fault = as;
  return (await runCase(backend, one, { name: "made", files: {} })).problems;
};

test("a backend that does what the case says passes", async () => {
  assert.deepEqual(await run(""), []);
});

test("each way of being wrong is named", async () => {
  assert.match((await run("accepts")).join(), /step 2.*answered 200, not 400/);
  assert.deepEqual(await run("content"), [
    'SITE/pages/L1 is "<p>1</p> ", not "<p>1</p>"',
  ]);
  assert.match((await run("order")).join(), /SITE\/order\/0/);
});

test("a kept part that is not in the answer stops the case", async () => {
  const [step] = testCase.steps;
  const problems = await run("", {
    ...testCase,
    steps: [{ ...step, keep: { L1: "/data/nothing" } }],
  });
  assert.match(problems.join(), /the answer has no \/data\/nothing/);
});

test("a wrong password is said, not tested around", async () => {
  const wrong = new Backend(backend.url, "admin", "wrong");
  await assert.rejects(wrong.signIn(), /answered 403/);
});

test("connection settings are read, not run", () => {
  assert.deepEqual(
    parseSettings('window.appSettings ={"a":"}\\"{","b":{"c":1}};boom()'),
    { a: '}"{', b: { c: 1 } },
  );
  assert.throws(() => parseSettings("nothing"), /does not set/);
  assert.throws(() => parseSettings('window.appSettings={"a":1'), /complete/);
});

test("kept values fill in, whole or inside text", () => {
  const kept = { L1: "id-1", ITEMS: [{ a: 1 }] };
  assert.deepEqual(filled({ a: "{{ITEMS}}", b: ["/x/{{L1}}/y"] }, kept), {
    a: [{ a: 1 }],
    b: ["/x/id-1/y"],
  });
  assert.throws(() => filled("{{L9}}", kept), /Nothing was kept as L9/);
  assert.equal(at({ "a/b": [{ c: 2 }] }, "/a~1b/0/c"), 2);
});

test("longer ids are named first, and missing is not the same as null", () => {
  assert.deepEqual(
    renamed({ "id-10": "id-1" }, { "id-1": "A", "id-10": "B" }),
    {
      B: "A",
    },
  );
  assert.equal(differences({ a: null }, {}).length, 1);
  assert.equal(differences({}, { a: 1 }).length, 1);
  assert.equal(differences([], {}).length, 1);
  assert.deepEqual(differences({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }), []);
});

test("zip entries come from the archive's directory", () => {
  const name = Buffer.from("pages/é.html");
  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  assert.deepEqual(zipEntries(Buffer.concat([entry, name, end])), [
    "pages/é.html",
  ]);
  assert.throws(() => zipEntries(Buffer.from("no")), /not a zip/);
});

test("every case is complete: named for its file, with what to expect", () => {
  const folder = new URL("../cases/", import.meta.url);
  const files = readdirSync(new URL("files/", folder));
  for (const file of readdirSync(new URL("http/", folder))) {
    const one = JSON.parse(readFileSync(new URL(`http/${file}`, folder)));
    assert.equal(`${one.id}.json`, file);
    assert.ok(one.title && one.expect, file);
    const kept = new Set(["SITE", "SITE_ADDRESS"]);
    for (const step of [...(one.before ?? []), ...(one.steps ?? [])]) {
      assert.ok(step.does && step.method && step.path, `${file}: ${step.does}`);
      for (const field of Object.values(step.form ?? {})) {
        assert.ok(!field.file || files.includes(field.file), file);
      }
      Object.keys(step.keep ?? {}).forEach((name) => kept.add(name));
    }
    for (const [name, site] of Object.entries(one.expect)) {
      assert.ok(kept.has(name), `${file}: ${name}`);
      assert.ok(site.site && site.order.length > 0, `${file}: ${name}`);
    }
  }
});
