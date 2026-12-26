// Talks to a HAXcms backend the way its dashboard and editor do: sign in for
// a JWT, read the connection settings for the tokens and the address of the
// APIs, then send them with each request. Everything here is HTTP, so the
// backend can be written in anything and run anywhere.

/** The settings object a connection-settings script assigns; never run. */
export function parseSettings(script) {
  const at = script.search(/window\.appSettings\s*=/);
  const start = at === -1 ? -1 : script.indexOf("{", at);
  if (start === -1) {
    throw new Error("connection-settings does not set window.appSettings");
  }
  let depth = 0;
  let quoted = false;
  for (let i = start; i < script.length; i++) {
    const c = script[i];
    if (quoted) {
      if (c === "\\") {
        i++;
      } else if (c === '"') {
        quoted = false;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === "{") {
      depth++;
    } else if (c === "}" && --depth === 0) {
      return JSON.parse(script.slice(start, i + 1));
    }
  }
  throw new Error("window.appSettings is not complete");
}

export class Backend {
  constructor(url, user, password) {
    this.url = url.replace(/\/+$/, "");
    this.user = user;
    this.password = password;
  }

  /** One request; the answer as { status, bytes, text, json }. */
  async send(method, address, { headers = {}, body } = {}) {
    const response = await fetch(new URL(address, `${this.url}/`), {
      method,
      headers,
      body:
        body === undefined || body instanceof FormData
          ? body
          : JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(120000),
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    const text = bytes.toString("utf8");
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // not every answer is JSON
    }
    return { status: response.status, bytes, text, json };
  }

  async signIn() {
    const answer = await this.send("POST", "/system/api/v1/session/login", {
      headers: { "content-type": "application/json" },
      body: { username: this.user, password: this.password },
    });
    if (!answer.json?.jwt) {
      throw new Error(`Signing in as ${this.user} answered ${answer.status}`);
    }
    this.jwt = answer.json.jwt;
    this.dashboard = await this.settings();
  }

  // the settings differ by the page that asks, which the Referer names
  async settings(page) {
    const headers = { authorization: `Bearer ${this.jwt}` };
    if (page) {
      headers.referer = this.url + page;
    }
    const answer = await this.send(
      "GET",
      "/system/api/v1/session/connection-settings",
      { headers },
    );
    if (answer.status !== 200) {
      throw new Error(`connection-settings answered ${answer.status}`);
    }
    return parseSettings(answer.text);
  }

  headers(body) {
    const headers = {
      accept: "application/json",
      authorization: `Bearer ${this.jwt}`,
      [this.dashboard.userTokenHeader || "X-HAXCMS-User-Token"]:
        this.dashboard.userToken,
    };
    if (!(body instanceof FormData)) {
      headers["content-type"] = "application/json";
    }
    return headers;
  }

  system(method, path, body) {
    return this.send(method, `/system/api/v1${path}`, {
      headers: this.headers(body),
      body,
    });
  }

  /** Make a site and answer how to reach it. */
  async createSite(name, build) {
    const body = {
      jwt: this.jwt,
      token: this.dashboard.token,
      site: { name, description: "Contract test site" },
      ...(build ? { build } : {}),
    };
    const answer = await this.send("POST", "/system/api/v1/sites", {
      headers: {
        ...this.headers(body),
        ...(this.dashboard.createSiteHeaders || {}),
      },
      body,
    });
    const made = answer.json?.data?.metadata?.site?.name;
    if (answer.status !== 200 || !made) {
      throw new Error(
        `Creating a site answered ${answer.status}: ${answer.text.slice(0, 300)}`,
      );
    }
    return this.openSite(made);
  }

  async openSite(name) {
    const settings = await this.settings(`/_sites/${name}/`);
    const api = (settings.siteApiBasePath || `/_sites/${name}/x/api`).replace(
      /\/+$/,
      "",
    );
    const site = { name, api, address: api.replace(/\/x\/api$/, "") };
    site.send = (method, path, body) =>
      this.send(method, api + path, {
        headers: {
          ...this.headers(body),
          "X-HAXCMS-Site-Token": settings.siteToken,
        },
        body,
      });
    return site;
  }
}
