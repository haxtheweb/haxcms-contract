# HAXcms contract

What makes something a HAXcms backend: the pieces it carries and the cases it passes. haxcms-nodejs and haxcms-php are the two today. A backend in another language would carry the same pieces, answer the same API and pass the same cases. Background: [haxtheweb/issues#3450](https://github.com/haxtheweb/issues/issues/3450).

`contract.json` lists every shared piece: where its one source is, where each backend keeps its copy, and how the two are compared.

| Area       | What it settles                                          |
| ---------- | -------------------------------------------------------- |
| `api`      | What the site and system APIs accept and answer          |
| `site`     | What a site folder holds and what a new site starts from |
| `entities` | What is stored, where, and by what rules                 |
| `content`  | What stored content may hold                             |
| `cases`    | Inputs and the exact results both backends must give     |
| `plugins`  | How plugins run, and the core plugins that ship          |

## Check the backends

With the repositories side by side in one folder:

```sh
npm install
npm run check
```

It changes nothing. It exits 1 when a copy doesn't match its source and says which file, and 2 when a repository isn't there to check. `--only haxcms-php` reports one repository. Without the repositories, `npm run check -- --root repos --clone` fetches just the files it compares.

The check runs every night on each repository's main branch, and the HAX release runs it before anything is tagged. It doesn't run on a backend's pull requests: a shared change is a pull request in each repository, and they can't all land at once.

## Test a backend

The [HTTP cases](cases/README.md) make sites on a running backend and check exactly what it did, over HTTP alone. A backend in any language can be tested with them:

```sh
HAXCMS_PASSWORD=... npm run http -- --url http://localhost:3000 --user admin
```

haxcms-nodejs and haxcms-php are tested every night.

## Change a shared piece

1. Change it at its source, as `contract.json` names it.
2. Copy it to each backend, in a pull request per repository.
3. Run the check.

Never edit a copy. A new shared piece gets a line in `contract.json`.
