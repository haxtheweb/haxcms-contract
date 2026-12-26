# HTTP cases

What a HAXcms backend does, as requests anyone can send. Each file in `http/` is one case: make a new site, send its `steps`, then read the site back. The answers and the site have to be exactly what the case says.

The cases are plain JSON and use nothing but HTTP, so they test a backend in any language. You can also write your own runner for them; this page is all it needs.

## Run them

Against a server that is already running:

```sh
HAXCMS_PASSWORD=... npm run http -- --url http://localhost:3000 --user admin
```

Use a server made for testing. Every case makes a site and leaves it there.

Against a fresh haxcms-nodejs or haxcms-php, with `create` and that backend checked out beside this repository:

```sh
npm run http:local -- --backend php
```

`--case 34-bulk-outline-save` runs one case.

## A case

| Key           | What it is                                                                                          |
| ------------- | --------------------------------------------------------------------------------------------------- |
| `id`, `title` | Its file name, and what it shows                                                                    |
| `before`      | Steps sent before the site is made                                                                  |
| `build`       | What the new site is made from, sent as `build` when it is created. Without it, the default starter |
| `steps`       | The requests, in order                                                                              |
| `expect`      | What each site holds at the end, by name: `SITE`, and any other a step kept                         |

A step:

| Key                      | What it is                                                                                                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `does`                   | What it does, in words                                                                                                                                           |
| `api`                    | Where `path` starts: the site's API (when left out), `system` for `/system/api`, or `server` for the server's own address, sent without signing in               |
| `method`, `path`, `body` | The request. `form` in place of `body` is a multipart form; a field that names a `file` sends that file from `files/`, called `name` if it has one               |
| `keep`                   | Parts of the answer to use later: a name, and where the part is as a [JSON Pointer](https://www.rfc-editor.org/rfc/rfc6901)                                      |
| `expect`                 | `status` (200 when left out), `body` (values by JSON Pointer), `without` (text the answer must not have), `zip` (the entries of a zip archive that match `only`) |

`{{NAME}}` stands for something kept. `{{SITE}}` is the site's name, `{{SITE_ADDRESS}}` its address, and `{{L0}}`, `{{L1}}`, ... the ids of the pages it started with, in order. Pages that steps add are kept as the next `L` numbers.

Every step runs, even after one that failed.

## What a site holds

Read from the site's address, signed out, except for `files`:

| Key     | What it is                                                                                                                                                                                    |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `site`  | `site.json` without its pages                                                                                                                                                                 |
| `order` | The pages as `site.json` lists them                                                                                                                                                           |
| `items` | Each page's record                                                                                                                                                                            |
| `pages` | Each page's HTML file                                                                                                                                                                         |
| `files` | Only in cases that have it: the files the site's API lists. `is` names the test file it still is, byte for byte. An image the backend wrote again is `another file`, and its size is left out |

These change every run, so they are replaced before comparing. Nothing else is:

- Ids become names: `L1` for a page a step kept, `OTHER1` for one it did not, `FILE1` for a file a page uses, `SITE_ID`, and `SITE` for the site's name.
- `created` and `updated` dates are taken out.
- The folder the server keeps its sites in becomes `SITES/` in `location`.

## Sign in

1. `POST /system/api/v1/session/login` with `username` and `password` answers a `jwt`. Send it as `Authorization: Bearer <jwt>` from then on.
2. `GET /system/api/v1/session/connection-settings` answers a script that sets `window.appSettings`. Its `userToken` goes in the `X-HAXCMS-User-Token` header, or the one `userTokenHeader` names.
3. The same request with the site's page as the `Referer` answers that site's `siteToken`, for the `X-HAXCMS-Site-Token` header, and `siteApiBasePath`, where the site's API is.

## Add or change a case

1. Write `http/<id>.json` with its steps, and `"expect": { "SITE": {} }`.
2. Run it with `--update`, which fills in what haxcms-nodejs did: `npm run http:local -- --backend nodejs --case <id> --update`.
3. Read every line it wrote. That becomes the rule for every backend.
4. Run it on haxcms-php without `--update`.
