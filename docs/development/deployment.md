# Deployment and releases

## Documentation

Documentation is published by `.github/workflows/docs.yml`.

### Pipeline

On a push to `main` that changes documentation, the lockfile, package metadata, or the workflow:

1. GitHub checks out full history.
2. CI installs the pinned pnpm and Node versions.
3. Dependencies are installed from the frozen lockfile.
4. VitePress builds `docs/.vitepress/dist`.
5. The build directory is uploaded as a Pages artifact.
6. The deploy job publishes that artifact to the `github-pages` environment.

The workflow also supports manual dispatch. Deployment concurrency does not cancel an in-progress publish, preventing a partially replaced Pages release.

### Repository setup

In **Settings → Pages**, set the build and deployment source to **GitHub Actions**. The workflow requires these permissions, declared at workflow level:

- `contents: read`
- `pages: write`
- `id-token: write`

The expected site URL is `https://sassanh.github.io/requireganizer/`.

### Pull-request validation

The quality workflow builds the docs through `pnpm run check`, but it does not publish from pull requests. Only the dedicated Pages workflow deploys, and only from `main` or a manual run.

### Troubleshooting

- A blank or asset-less page usually indicates an incorrect VitePress `base`.
- A missing package during CI usually means `pnpm-lock.yaml` was not updated with `package.json`.
- A deployment permission error usually means Pages is not configured for GitHub Actions or the workflow permissions were changed.
- Broken internal links fail `pnpm run docs:build`; fix them before deployment.

## The hosted application

`pnpm run cf:build` builds the server build of the interface into `dist/cf-assets/` and the Worker with its Durable Object into `dist/cf-worker.mjs`, which `wrangler.jsonc` deploys. Authentication is the Cloudflare Access application on the Worker's custom domain: Access puts the signed-in identity on every request it admits, as a token it signs, and the Worker checks that token and serves nothing to a request without one it accepts. The application signs no one in itself.

Each signed-in spec owner gets an index of their own, a Durable Object that lists their projects and keeps the agent templates and providers' keys every project of theirs shares. Each project is kept in a Durable Object of its own: its identity, its record, a row for each content-addressed piece, and the coding agents' sessions on it. The projects overview links to the index, which creates, renames and deletes each project through the project's own object; a project's page links to that object. Opening the address again as the same person returns to the same projects.

The images and text files thread messages name are kept in an R2 bucket, bound to the Worker as `FILES`, each under its spec owner, its project and the hash of its bytes. Pages read and write them through the Worker at `/files/`. `wrangler.jsonc` names the bucket, so every deployment of this Worker uses the same one. To run a second Worker with objects of its own, give it a name and a bucket of its own there.

The same host serves each project to a coding agent over MCP at `https://<host>/mcp/<project id>`, using the Streamable HTTP transport; **Copy MCP address** on the project's card in the projects overview copies it. A tool call reaches the same project the page shows, and the page hears of the change through its own link. The endpoint sits behind the same Access application as the page, so it serves only the signed-in spec owner's projects, and an id they hold no project by is answered 404: give the connector the endpoint's full URL, such as `https://requireganizer.sassanh.com/mcp/<project id>`, and let it sign in through Access.

Points that decide whether it opens:

- The Worker answers on its custom domain, `requireganizer.sassanh.com`, attached to it in the Cloudflare dashboard, with `workers_dev` off in `wrangler.jsonc` so no other address reaches it.
- The Access application covers the whole hostname, `/connect`, `/files/` and `/mcp/` included.
- The bucket `wrangler.jsonc` names exists. Create it once, with `wrangler r2 bucket create requireganizer-files`.
- Only the emails the Access policy admits reach the deployment, and each of them starts with an empty project.

The Worker checks the token Access puts on a request in `Cf-Access-Jwt-Assertion`: its signature against the team's public keys, which it reads from `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`, its issuer, its audience and its expiry. So a request that reaches the Worker some other way opens no project, even carrying a token Access gave for another application. The Worker needs two values for that, both shown in the Cloudflare dashboard:

- `ACCESS_TEAM_DOMAIN`: the team's domain, such as `myteam.cloudflareaccess.com`, under **Zero Trust → Settings → Custom Pages**.
- `ACCESS_AUD`: the application's audience tag, under **Zero Trust → Access → Applications**, in the application's **Overview**.

Neither is a secret, but keep them as secrets so a deploy never drops them:

```bash
wrangler secret put ACCESS_TEAM_DOMAIN
wrangler secret put ACCESS_AUD
```

Without both, every request is refused, and the Worker's log says which values are missing.

A coding agent downloads a whole text file with a link to the bucket itself, which works for five minutes. To sign those links, the Worker needs three more secrets; without them, agents still read text files in parts:

- `FILES_S3_URL`: the bucket's **S3 API** address, under **R2 → the bucket → Settings**.
- `FILES_ACCESS_KEY_ID` and `FILES_SECRET_ACCESS_KEY`: an R2 API token with **Object Read only** permission for this bucket alone, made from the R2 overview.

Deploy with:

```bash
pnpm run cf:deploy
```

A deployment that still holds the old `PROJECT_TOKEN` secret ignores it; remove it with `wrangler secret delete PROJECT_TOKEN`.

`pnpm run cf:dev` builds and serves the deployment locally at `http://127.0.0.1:8787`, where no Access stands in front. There `.dev.vars` gives `DEV_IDENTITY`, the account the local server stands in as, so two identities reach two projects. Never set `DEV_IDENTITY` on a deployment: it would sign every visitor in as that account.

## The npm package

`.github/workflows/release.yml` publishes `dist/` to npm as `requireganizer`. The repository is also the Claude Code plugin and its marketplace, in `.claude-plugin/`; the plugin runs the server of its own version with `npx`. To release:

1. Set the version in `package.json` and in `.claude-plugin/plugin.json`, both its `version` and the `requireganizer@<version>` its server runs, and commit them to `main`. The tests fail while they differ.
2. Tag that commit with a signed tag named after the version, then push the tag:

   ```bash
   git tag -s v0.1.0 -m v0.1.0
   git push origin v0.1.0
   ```

The workflow publishes nothing unless:

- GitHub shows the tag as **Verified**: signed, under its name, with a signing key added to a GitHub account;
- the tagged commit is on `main`;
- the tag names the version in `package.json`;
- `pnpm run check` passes on the tagged commit.

npm publishes with provenance. Once npm has the version, the workflow creates the tag's GitHub release, with notes GitHub generates from the changes since the previous release.

### npm setup

The workflow publishes as the package's trusted publisher on npmjs.com, with no token: GitHub Actions, user `sassanh`, repository `requireganizer`, workflow `release.yml`, environment `release-npm`, with `npm publish` allowed. Renaming the workflow file or the environment needs the same change there.
