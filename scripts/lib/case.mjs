// Runs one HTTP case (cases/http/<id>.json) against a backend. The format is
// described in cases/README.md.
import { differences, fixtureNames, readSite, renamed } from "./site.mjs";
import { zipEntries } from "./zip.mjs";

/** The value a JSON pointer names, or undefined. */
export function at(value, pointer) {
  return pointer
    .split("/")
    .slice(1)
    .reduce(
      (held, key) => held?.[key.replaceAll("~1", "/").replaceAll("~0", "~")],
      value,
    );
}

/** Put what earlier steps kept in place of each {{NAME}}. */
export function filled(value, kept) {
  if (typeof value === "string") {
    const whole = /^\{\{(\w+)\}\}$/.exec(value);
    const held = (name) => {
      if (!Object.hasOwn(kept, name)) {
        throw new Error(`Nothing was kept as ${name}`);
      }
      return kept[name];
    };
    return whole
      ? held(whole[1])
      : value.replace(/\{\{(\w+)\}\}/g, (_, name) => held(name));
  }
  if (Array.isArray(value)) {
    return value.map((one) => filled(one, kept));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, one]) => [key, filled(one, kept)]),
    );
  }
  return value;
}

function formOf(fields, kept, files) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    if (value && typeof value === "object") {
      const bytes = files[value.file];
      if (!bytes) {
        throw new Error(`No test file ${value.file}`);
      }
      form.append(name, new Blob([bytes]), value.name || value.file);
    } else {
      form.append(name, String(filled(value, kept)));
    }
  }
  return form;
}

function problemsWith(expect, answer, kept) {
  const problems = [];
  const wanted = expect.status ?? 200;
  if (answer.status !== wanted) {
    problems.push(
      `answered ${answer.status}, not ${wanted}: ${answer.text.slice(0, 300)}`,
    );
    return problems;
  }
  for (const [pointer, value] of Object.entries(expect.body ?? {})) {
    const got = at(answer.json, pointer);
    if (differences(filled(value, kept), got).length > 0) {
      problems.push(`${pointer} is ${JSON.stringify(got)}`);
    }
  }
  for (const text of expect.without ?? []) {
    if (answer.text.includes(filled(text, kept))) {
      problems.push(`still names ${text}`);
    }
  }
  if (expect.zip) {
    const only = new RegExp(expect.zip.only);
    const names = Object.fromEntries(
      Object.entries(kept)
        .filter(([, value]) => typeof value === "string")
        .map(([name, value]) => [value, name]),
    );
    const got = zipEntries(answer.bytes)
      .filter((name) => only.test(name) && !name.endsWith("/"))
      .map((name) => renamed(name, names));
    for (const name of expect.zip.entries) {
      if (!got.includes(name)) {
        problems.push(`the zip has no ${name}`);
      }
    }
    for (const name of got) {
      if (!expect.zip.entries.includes(name)) {
        problems.push(`the zip also has ${name}`);
      }
    }
  }
  return problems;
}

/**
 * @param {object} backend signed in
 * @param {object} testCase
 * @param {{ name: string, files: Object<string, Buffer> }} options the name
 *   of the site to make, and the test files by name
 * @returns {Promise<{ problems: string[], sites: object }>} what went wrong,
 *   and what the sites held at the end
 */
export async function runCase(backend, testCase, { name, files }) {
  const kept = {};
  const problems = [];
  let site = null;
  const run = async (step) => {
    const body = step.form
      ? formOf(step.form, kept, files)
      : step.body && filled(step.body, kept);
    const path = filled(step.path, kept);
    if (step.api === "system") {
      return backend.system(step.method, path, body);
    }
    if (step.api === "server") {
      return backend.send(step.method, path);
    }
    return site.send(step.method, path, body);
  };
  const steps = async (list, when) => {
    for (const [i, step] of (list ?? []).entries()) {
      const answer = await run(step);
      for (const problem of problemsWith(step.expect ?? {}, answer, kept)) {
        problems.push(`${when} ${i + 1}, ${step.does}: ${problem}`);
      }
      for (const [as, pointer] of Object.entries(step.keep ?? {})) {
        const value = at(answer.json, pointer);
        if (value === undefined) {
          throw new Error(
            `${when} ${i + 1}, ${step.does}: the answer has no ${pointer} (${answer.status}: ${answer.text.slice(0, 200)})`,
          );
        }
        kept[as] = value;
      }
    }
  };
  const sites = {};
  try {
    await steps(testCase.before, "before the site, step");
    site = await backend.createSite(name, filled(testCase.build, kept));
    kept.SITE = site.name;
    kept.SITE_ADDRESS = site.address;
    const made = await backend.send("GET", `${site.address}/site.json`);
    for (const [i, item] of (made.json?.items ?? []).entries()) {
      kept[`L${i}`] = item.id;
    }
    await steps(testCase.steps, "step");
    for (const [which, expected] of Object.entries(testCase.expect ?? {})) {
      const known = Object.fromEntries(
        Object.entries(kept)
          .filter(
            ([as, id]) =>
              (/^L\d+$/.test(as) || Object.hasOwn(testCase.expect, as)) &&
              typeof id === "string",
          )
          .map(([as, id]) => [id, as]),
      );
      const one = which === "SITE" ? site : await backend.openSite(kept[which]);
      sites[which] = await readSite(
        backend,
        one,
        known,
        expected.files && fixtureNames(files),
      );
      for (const { path, expected: wanted, got } of differences(
        expected,
        sites[which],
      )) {
        problems.push(
          `${which}${path} is ${JSON.stringify(got)}, not ${JSON.stringify(wanted)}`,
        );
      }
    }
  } catch (e) {
    problems.push(e.message);
  }
  return { problems, sites };
}
