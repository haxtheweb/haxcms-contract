// What a site holds, read over HTTP and written so that two runs and two
// backends compare equal: ids become names (L0, FILE1, ...), and the dates
// and the site's own name and address, which differ every time, are taken
// out. Nothing else is: what is left has to match exactly.
import { createHash } from "node:crypto";

const DATES = new Set(["created", "updated"]);

/** Every id in a value (keys too) as its name, longest id first. */
export function renamed(value, names) {
  const ids = Object.keys(names).sort((a, b) => b.length - a.length);
  const rename = (one) => {
    if (typeof one === "string") {
      return ids.reduce((text, id) => text.split(id).join(names[id]), one);
    }
    if (Array.isArray(one)) {
      return one.map(rename);
    }
    if (one && typeof one === "object") {
      return Object.fromEntries(
        Object.entries(one).map(([key, held]) => [rename(key), rename(held)]),
      );
    }
    return one;
  };
  return rename(value);
}

function withoutDates(value) {
  if (Array.isArray(value)) {
    return value.map(withoutDates);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([key, held]) =>
            !DATES.has(key) ||
            (typeof held !== "number" && typeof held !== "string"),
        )
        .map(([key, held]) => [key, withoutDates(held)]),
    );
  }
  return value;
}

const fingerprint = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Name each uploaded test file by its bytes. */
export function fixtureNames(files) {
  return Object.fromEntries(
    Object.entries(files).map(([name, bytes]) => [fingerprint(bytes), name]),
  );
}

// The files a site lists. One that is still the file that was uploaded says
// which; an image the backend wrote again depends on its encoder, so its
// bytes and size are not compared.
async function readFiles(backend, site, fixtures) {
  const answer = await site.send("GET", "/v1/files?limit=200");
  if (answer.status !== 200) {
    throw new Error(`The file list answered ${answer.status}`);
  }
  const files = {};
  for (const file of answer.json.data.files) {
    const got = await backend.send(
      "GET",
      `${site.address}/${encodeURI(file.path)}`,
    );
    const is = fixtures[fingerprint(got.bytes)];
    files[file.path] = {
      name: file.name,
      mimetype: file.mimetype,
      ...(is ? { is, size: file.size } : { is: "another file" }),
    };
  }
  return files;
}

/**
 * @param {object} backend
 * @param {object} site from backend.createSite or openSite
 * @param {object} known name by id: the pages and sites the case has named
 * @param {object} [fixtures] fixtureNames(...), to read the files too
 */
export async function readSite(backend, site, known, fixtures) {
  const answer = await backend.send("GET", `${site.address}/site.json`);
  if (answer.status !== 200 || !answer.json) {
    throw new Error(`site.json answered ${answer.status}`);
  }
  const manifest = answer.json;
  const names = { ...known };
  const items = manifest.items;
  let others = 0;
  for (const item of items) {
    names[item.id] ??= `OTHER${++others}`;
  }
  if (manifest.id) {
    names[manifest.id] = "SITE_ID";
  }
  let files = 0;
  for (const item of items) {
    for (const id of item.metadata?.files ?? []) {
      if (typeof id === "string" && id !== "") {
        names[id] ??= `FILE${++files}`;
      }
    }
  }
  const pages = {};
  for (const item of items) {
    const page = await backend.send("GET", `${site.address}/${item.location}`);
    pages[names[item.id]] =
      page.status === 200 ? page.text : `answered ${page.status}`;
  }
  // where a server puts its sites is up to the server
  const sites = site.address.slice(0, site.address.lastIndexOf("/") + 1);
  if (typeof manifest.location === "string" && sites !== "") {
    manifest.location = manifest.location.replace(sites, "SITES/");
  }
  const found = {
    site: { ...manifest, items: undefined },
    // the pages as site.json lists them, each under its name
    order: items.map((item) => item.id),
    items: Object.fromEntries(items.map((item) => [item.id, item])),
    pages,
  };
  delete found.site.items;
  if (fixtures) {
    found.files = await readFiles(backend, site, fixtures);
  }
  return withoutDates(renamed(found, names));
}

/** Every place two values part: [{ path, expected, got }]. */
export function differences(expected, got, path = "", found = []) {
  if (Object.is(expected, got)) {
    return found;
  }
  const isGroup = (one) => one !== null && typeof one === "object";
  if (
    !isGroup(expected) ||
    !isGroup(got) ||
    Array.isArray(expected) !== Array.isArray(got)
  ) {
    found.push({ path, expected, got });
    return found;
  }
  for (const key of new Set([...Object.keys(expected), ...Object.keys(got)])) {
    differences(expected[key], got[key], `${path}/${key}`, found);
  }
  return found;
}
