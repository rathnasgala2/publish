# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Reader extras (schemas 3.64.0). Intake carries a post's `social` (share card
  text and share link) and `embed` (a framed widget) front matter, and the
  publication's `embeds` (`allowedOrigins`), into the build input unchanged. It
  reads `gala/modules/ads.json` (schema `ads-config`) into `modules.ads.config`;
  an absent file leaves the member out and an invalid file fails the build
  naming `gala/modules/ads.json`. A post's `announcement` front matter is
  accepted and, like `newsletter`, is not a build-input member. A
  `canonicalBase` with a path (`https://example.com/blog/`) is unchanged: it is
  the base URL, files stay at the artifact root, and the generation marker is
  read at `<base>.well-known/gala-generation.json`.
- Author photo. An author file's `avatarRef` is no longer refused with
  `AUTHOR_AVATAR_UNSUPPORTED`; it is checked like `defaultImageRef` (a path from
  the repository root under an asset root, a regular file, a raster image within
  the limits, no symlink) and handed to the renderer as `authors[].avatar`
  (`{path, sourceDigest}`). Problems are `SOURCE_ERROR` findings
  `AUTHOR_AVATAR_MISSING`, `AUTHOR_AVATAR_UNSUPPORTED_TYPE` and
  `AUTHOR_AVATAR_UNRESOLVED`. Sites pick this up by pinning the new toolchain
  commit in their caller workflow.

### Fixed

- The platform sharing list reaches the managed build. It was fetched inside the
  `--network none` sandbox, where it always timed out, so every published site
  showed only "copy link" and logged `SHARING_DEFAULTS_UNAVAILABLE`. A new step
  of the build job (`scripts/workflow/fetch-sharing-list.mjs`) now fetches it
  before the sandbox, with the same timeout, two tries, JSON-only, 64 KiB cap
  and shape check, and `scripts/sandbox-build.sh --sharing-dir` mounts the file
  read-only (`GALA_SHARING_LIST_FILE`); `resolveSharing` then reads only that
  file. A failed fetch writes nothing, the build keeps the site's own targets or
  copy-link, and the warning says the list was not fetched before the build.
  Without the variable (local stack, `preview`, tests) the direct fetch is
  unchanged. Sites pick this up by pinning the new toolchain commit in their
  caller workflow.

### Added

- Intake carries an author's former display names into the build input:
  `extensions["com.galascribe.former-names"]` of the author file becomes the
  normalized author's optional `formerNames` (only strings the schema accepts as
  a display name, one line, not the current name, no duplicates, the newest 20;
  anything malformed is dropped and never fails a build). It needs schemas
  3.61.0, whose closed author shape admits the member, so it merges in the same
  step as the pin to 3.61.0.

- Intake carries `publication.json`'s `listen.podcast` into the build input as
  `publication.listen.podcast`, its `cover` resolved like the brand mark
  (`{path, sourceDigest}`, in the media inventory and the repository digest). A
  cover that is absent, not a PNG or JPEG by its bytes, or not square at 1400 to
  3000 pixels does not fail the publish: with the feed on, the `podcast` member
  is left out (the site publishes, `/feed/podcast.xml` is not built) and a
  `PODCAST_COVER_UNUSABLE` warning is added to the build result's findings. The
  same happens for what the template refuses and the schema allows: a PNG that
  is not 8-bit, not a colour type it converts, interlaced or malformed to its
  end, a JPEG that is not one baseline, extended or progressive frame of 1, 3 or
  4 (Adobe) components, and a blank category or description, a line break in the
  description or an owner address without a dotted domain (these warn as
  `PODCAST_SETTING_UNUSABLE`). A file that is damaged inside its pixel data
  cannot be told from the header and still fails the template's build. The front
  matter keys `newsletterTag` and `newsletterSubjectB` validate and are not
  copied into the build input. Needs schemas 3.53.0.
- Intake carries `publication.json`'s `recommendations` (at most 24 of
  `{url, title, description?, addedOn?}`) into the build input as
  `publication.recommendations`; a Galascribe newsletter's `welcome` and
  `afterSignupUrl` and the interactions config's `comments.likes` already ride
  with the objects intake copies whole, and now have tests. Needs schemas
  3.32.0.
- Intake inventories the PDFs of document `file` blocks as `content[].media[]`
  entries of `mediaType` `application/pdf` (under an `assetRoots` entry, a
  regular file, `.pdf` by name and `%PDF-` by its bytes, at most 10 MiB a file;
  200 entries a document counting images), so the template's content-files step
  resolves them. A problem reuses `MEDIA_REFERENCE_UNRESOLVED` or
  `MEDIA_LIMIT_EXCEEDED` with `evidence.origin` `file`; see `README.md`,
  "Recommendations, file blocks and comment likes".

### Changed

- Serve `theme-storybook` 4.2.2 (the `THEME_CATALOG` row carries the published
  tarball SHA-256; the Storybook renderer floor stays template 4.32.0), template
  4.33.0 and schemas 3.72.0; intake copies `appearance.mediaColor`.
- Serve template 4.32.0 and schemas 3.69.0 (exact pins) and the Storybook theme
  (`THEME_CATALOG` row `@rathnasgala2/theme-storybook` 4.2.0). A theme can carry
  a renderer floor (`THEME_TEMPLATE_FLOORS`, `requireTemplateForTheme`):
  Storybook needs template 4.32.0, enforced at intake
  (`LOCK_THEME_TEMPLATE_TOO_OLD`) and in `resolveThemeDirectory`
  (`THEME_TEMPLATE_TOO_OLD`). The peer range stays `^4.1.0`.
- Serve template 4.31.0 (exact pin; a `pagebreak` fenced block shows one page at
  a time in a post). Schemas stay 3.64.0. The peer range stays `^4.1.0`.
- Serve template 4.30.3 (exact pin; a path site's 404 page admits the public
  origin in its own content security policy; the Minimal theme's contents rail
  starts beside the title or below a cover). Schemas stay 3.64.0. The peer range
  stays `^4.1.0`.
- Serve template 4.30.2 (exact pin; a path site's ads script list now carries
  document-relative script URLs; the Minimal theme's contents rail is back in
  the left column). Schemas stay 3.64.0. The peer range stays `^4.1.0`.
- Serve template 4.30.1 (exact pin; a site whose public address has a path and
  whose files sit at the artifact root now links with document-relative URLs;
  the Minimal theme's contents rail shares the article grid). Schemas stay
  3.64.0. The peer range stays `^4.1.0`.
- Serve template 4.30.0 (exact pin; reader extras: social card text, share link,
  framed widget, ads). Schemas stay 3.64.0. The peer range stays `^4.1.0`.
- Serve template 4.29.0 (exact pin; every page's head carries a generator meta
  tag). Schemas stay 3.61.0. The peer range stays `^4.1.0`.
- Serve template 4.28.0 (exact pin; five content blocks: callout, steps, stats,
  compare and cta). Schemas stay 3.61.0. The peer range stays `^4.1.0`.
- Serve template 4.27.0 (exact pin; Mermaid diagrams drawn at build time).
  Schemas stay 3.61.0. The peer range stays `^4.1.0`.
- Serve template 4.26.0 (exact pin) and schemas 3.61.0 (exact pin). The peer
  range stays `^4.1.0`.
- Serve template 4.25.1 (exact pin; the scroll reveal moves content into place
  without fading it, so text below the fold keeps its contrast). Schemas stay
  3.58.0. The peer range stays `^4.1.0`.
- Serve template 4.25.0 (exact pin; a post's date is rewritten to the reader's
  own calendar day in the browser, and a site with no brand mark gets the
  generated tab icon `assets/gala-site-icon-v1.svg`). Schemas stay 3.58.0. The
  peer range stays `^4.1.0`.
- Serve template 4.24.0 (exact pin; the footer credit link now leads with "Own
  your audience instead of renting it."). Schemas stay 3.58.0. The peer range
  stays `^4.1.0`.
- Serve schemas 3.58.0 and template 4.23.0 (exact pins). The template's
  render-policy identity changes (footnotes), so a body normalized by 4.22.0 is
  refused by 4.23.0 until intake normalizes it again; the starter repository's
  pins move with this toolchain. The peer range stays `^4.1.0`.
- Serve template 4.22.0 (exact pin; adds the root-level `<publication id>.txt`
  key file to every build). The peer range stays `^4.1.0`.
- Validate against schemas 3.56.2 (exact pin; OpenAPI-only release, the JSON
  Schemas are unchanged).
- Serve `theme-default`, `theme-flashy`, `theme-minimal` and `theme-zebra` 4.2.1
  and `theme-amaze` and `theme-editorial` 4.2.2 (exact pins; the `THEME_CATALOG`
  rows carry the published tarball SHA-256 values at contract 4.1.0, and the
  fixture lock follows `theme-default`).
- Serve template 4.21.1 and validate against schemas 3.56.1 (exact pins). The
  peer range stays `^4.1.0`.
- Intake copies the publication's optional `postAction` and an article's
  optional `action` front-matter key into the build input as authored (absent
  stays absent).
- Serve template 4.21.0 and validate against schemas 3.56.0 (exact pins). The
  peer range stays `^4.1.0`.
- Intake copies an article's optional `summary` and `faq` front-matter keys into
  the build input (order and text unchanged; absent stays absent).
- Serve template 4.20.0 and validate against schemas 3.55.0 (exact pins). The
  peer range stays `^4.1.0`.
- Serve template 4.19.1 (exact pin; an undecodable podcast cover turns the
  podcast feed off with a `PODCAST_COVER_UNUSABLE` warning finding). Schemas
  3.53.0 is unchanged. The peer range stays `^4.1.0`.
- A `warning` finding the renderer records in the artifact manifest now travels
  in the build result as a `WARNING` finding, so the workflow log shows it.
- Serve schemas 3.53.0 and template 4.19.0 (exact pins). The template's
  render-policy identity changes, so a body normalized by 4.18.0 is refused by
  4.19.0 until intake normalizes it again; the starter repository's pins move
  with this toolchain. The peer range stays `^4.1.0`.
- Serve schemas 3.32.0 and template 4.14.0 (exact pins; adds the fenced `video`,
  `bookmark` and `file` blocks, galleries, `publication.recommendations` and
  per-comment likes). The template's render-policy identity changes, so a body
  normalized by 4.13.1 is refused by 4.14.0 until intake normalizes it again;
  the starter repository's pins move with this toolchain. The peer range stays
  `^4.1.0`.
- Serve template 4.13.1 (the interactive preview gains a GET cache and preview
  address validation; published site bytes are identical to 4.13.0 apart from
  the version string, the render-policy identity is unchanged and no theme
  moves). Schemas stay at 3.26.0.
- Serve template 4.13.0 (the browser `./preview` entry point adds interactive
  preview renderers and an interactive preview mode; published site bytes are
  identical to 4.12.0 apart from the version string, the render-policy identity
  is unchanged and no theme moves). Schemas stay at 3.26.0.
- Serve template 4.12.0 (the browser `./preview` entry point adds
  `renderHomePreview`; published site bytes are identical to 4.11.0 apart from
  the version string, the render-policy identity is unchanged and no theme
  moves). Schemas stay at 3.26.0.
- Serve template 4.11.0 (a browser `./preview` entry point; code inside markdown
  and markup fences highlights deterministically; published site bytes are
  identical to 4.10.0 apart from the version string, the render-policy identity
  is unchanged and no theme moves). Schemas stay at 3.26.0.
- Serve template 4.10.0 (render policy: markdown-it 14.3.3 and sanitize-html
  2.18.1; the styling contract stays at 4.1.0 and no theme moves). Schemas stay
  at 3.26.0.
- Serve template 4.9.0 with `theme-amaze` and `theme-editorial` 4.2.1 (exact
  pins; the patched themes' `THEME_CATALOG` rows carry the 4.2.1 tarball SHA-256
  values at contract 4.1.0). Schemas stay at 3.26.0.
- Serve schemas 3.26.0 and template 4.8.0 (exact pins; adds the Listen setting,
  the per-article `listen` audio and the template that renders them).
- Serve schemas 3.25.1 (exact pin of this package; adds the page-loss guard
  `pageCount`, performance budgets and `deleteDate` contracts).
- Serve schemas 3.23.0 (exact pin of this package; the audience HTTP contract,
  with no repository-side change from 3.22.0).
- Audience features: the workspace serves template 4.6.1 and schemas 3.22.0
  (exact pin of this package; the adapters stay on 3.8.0).
- Audience features: repository intake carries `publication.json`'s `sharing`,
  `newsletter` (link and Galascribe modes) and `contactForm` into
  `build-input.publication`, and `interactions.json`'s `follows` rides inside
  the embedded interactions config. The optional `gala/theme-pages/contact.md`
  becomes `contactForm.intro` (a rendered body in the source closure; absent or
  whitespace-only leaves the template's default intro). Findings:
  `CONTACT_INTRO_MISSING`, `CONTACT_INTRO_UNSUPPORTED_TYPE`,
  `CONTACT_INTRO_TOO_LARGE`, `CONTACT_INTRO_IMAGE_UNSUPPORTED`. A link-mode
  `newsletter` was never copied before and now reaches the template.
- The workspace serves template 4.5.1 (language chip label and localized author
  name on translated pages).
- Language variants: repository intake passes `translationOf` through to the
  build-input content record; the workspace serves template 4.5.0 and schemas
  3.21.0.
- Serve schemas 3.19.0 (exact pin of this package; the adapters stay on 3.8.0).
  Repository intake validates content front matter against
  `content-frontmatter:2.0.0` of that release, which adds the optional
  `publishAfter` member (`YYYY-MM-DD`, schema shape only). A `status: draft`
  file that carries it is accepted and, like any draft, is not built in publish
  mode. The member is never copied into `build-input.content[].frontmatter`
  (that copy is an explicit allow-list), so a published file that still carries
  it builds exactly as without it. A malformed value is a
  `SchemaValidationError` naming the file.

- `THEME_CATALOG` serves `theme-editorial` 4.2.0 (contract 4.1.0) with its
  registry tarball SHA-256, replacing the 4.1.0 row that template 4.4.x refuses.

- Serve template 4.4.1 (exact registry pin; layout fixes, styling contract
  unchanged); themes stay at 4.2.0 and the template contract stays 4.1.0.

### Added

- Repository intake carries Listen (schemas 3.26.0). `publication.json`'s
  optional `listen` (`{enabled}`) becomes `build-input.publication.listen`,
  always present (`{enabled: false}` when absent). An article's front matter
  `listen` (`{audio, durationSeconds, format}`) becomes
  `content[].frontmatter.listen`, with `audio` replaced by the checked file
  `{sourcePath, mediaType, bytes, sha256}`; a post without it has no `listen`.
  `resolveListenAudio` (in `content-media.js`) checks the file like an image (a
  path from the repository root, under an `assetRoots` entry, a regular file,
  never a symbolic link), sniffs MP3 (`ID3`, or an MPEG audio frame sync in the
  first two bytes: `audio/mpeg`) or M4A (an `ftyp` box at offset 4:
  `audio/mp4`), requires the name to agree (`.mp3` or `.m4a`), and holds the
  audio to 25 MiB a file and 512 MiB a publication, counted apart from the
  images. A file that two posts name is digested once. Problems reuse
  `MEDIA_REFERENCE_UNRESOLVED` (reasons `FILE_MISSING`, `OUTSIDE_ASSET_ROOTS`,
  `NOT_A_REGULAR_FILE`, `NOT_A_REPOSITORY_PATH`, `EXTERNAL_ADDRESS`,
  `UNSUPPORTED_FORMAT`, `EXTENSION_MISMATCH`) and `MEDIA_LIMIT_EXCEEDED` (limits
  `AUDIO_BYTES`, `AUDIO_TOTAL_BYTES`), each with `evidence.origin` `listen` and
  `evidence.pointer` `/listen/audio`, reported together with any image problem.
- Repository intake carries `publication.json`'s `listing`, `aiRights` and
  `performance` into `build-input.publication` and a post's front matter
  `deleteDate` into its content record (schemas 3.25.x, template 4.7.0). A
  fixture build proves a second listing page, `license.xml`, the `noai` robots
  meta and the removed-post notice.
- Repository intake reads `publication.json`'s optional `policies` (schemas
  3.16.0: `{terms, privacy}`, each `{title, body}` with `body` the repository
  path of a Markdown file; the schema requires `body` to end in `.md`). Each
  file is rendered like a content body (`normalizeAuthoredMarkdown`, the render
  policy identity, `text/html`, digests) and carried into the build input as
  `policies = {terms: {title, body}, privacy: {title, body}}` with each `body` a
  `renderableBody`; a policy page is not a content record (no front matter, not
  in `content[]`, never an edition source). An unusable file fails closed, every
  problem reported together: `POLICY_BODY_MISSING` (the path does not exist, or
  is not a regular file; a symbolic link is never accepted as the file),
  `POLICY_BODY_UNSUPPORTED_TYPE` (not `.md`, which the schema refuses first, or
  a file whose real location is outside the repository root, such as a symbolic
  link that points outside it), `POLICY_BODY_TOO_LARGE` (more than 131072 bytes,
  the API's reader cap), `POLICY_BODY_EMPTY` (empty or whitespace only) and
  `POLICY_BODY_IMAGE_UNSUPPORTED` (the rendered body contains an image). Absent
  `policies`, no `policies` member. It requires `@rathnasgala2/schemas` 3.16.0,
  the exact pin of this package.
- Repository intake reads an optional `gala/modules/analytics.json`, validates
  it against `analytics-config:2.0.0` and carries it into the build input as
  `modules.analytics = {config}` (absent file, no member; a malformed file is a
  schema-validation build error like `interactions.json`). It requires
  `@rathnasgala2/schemas` 3.16.0, the exact pin of this package.
- Repository intake supports the advanced-SEO inputs: `publication.json`
  `defaultImageRef` becomes `publication.defaultImage`, `appearance.json`
  `brandMark`/`wordmark` become `appearance.brandMark`/`wordmark`, and content
  `socialImageRef` becomes `frontmatter.socialImage` (each checked and digested
  like a hero; findings `PUBLICATION_DEFAULT_IMAGE_*`,
  `APPEARANCE_BRAND_MARK_*`, `APPEARANCE_WORDMARK_*`, `CONTENT_SOCIAL_IMAGE_*`
  ending `_MISSING`, `_UNSUPPORTED_TYPE` or `_UNRESOLVED`), and
  `publication.crawlers` and content `seo` are copied through.
  `publication.contactRef` is refused with `PUBLICATION_CONTACT_UNSUPPORTED`;
  the old `PUBLICATION_CONTACT_OR_DEFAULT_IMAGE_UNSUPPORTED` and
  `CONTENT_MEDIA_UNSUPPORTED` codes are gone. `APPEARANCE_MEDIA_UNSUPPORTED` now
  means `fontAssetRefs` only.
- `appearance.json`'s `tokens` (the author's palette, `{}` for the theme's
  default) is copied into the build-input appearance after schema validation; it
  was always `{}` before.

### Changed

- Schemas 3.10.0, template 4.1.0 and all six theme 4.1.0 packages; the
  `THEME_CATALOG` rows carry the 4.1.0 tarball SHA-256 values. Themes declare a
  `palette` and `templateRange` `^4.1.0`; the template refuses a theme without
  one.
- Template 4.2.0 (exact pin in the workspace toolchain; themes stay 4.1.0).
- Serve template 4.3.0: trailing-slash public URLs, seo overrides,
  icons/theme-color, readable tag routes; schemas 3.12.0.
- Serve template 4.4.0 and schemas 3.16.0 (exact pins; the workspace toolchain
  installs template 4.4.0 and themes default, amaze, flashy, minimal and zebra
  4.2.0). The 4.2.0 themes carry theme contract 4.1.0 and `templateRange`
  `^4.4.0`, so their `THEME_CATALOG` rows move to `contractVersion` 4.1.0 and
  the 4.2.0 tarball SHA-256 values. `theme-editorial` stays at 4.1.0 (contract
  4.0.0, which template 4.4.0 refuses) until its 4.2.0 is published.

### Changed

- Schemas 3.8.0, template 4.0.0 and all six theme 4.0.0 packages are installed
  from the public npm registry at exact versions; `THEME_CATALOG` carries the
  registry tarball SHA-256 and the `https://registry.npmjs.org/` identity. An
  isolated reusable-workflow checkout needs no sibling repositories to build a
  new site.

### Added

- Content images. Intake checks every repository file a document body image
  (`![alt](path)`) or a front matter `hero.path` refers to, and lists each body
  image in its document's `content[].media[]` as
  `{path, sourceDigest, mediaType, byteLength}` (distinct, ordered by path;
  present only when the document has a body image). A body `src` becomes a path
  by the renderer's own rule (one leading `/` or `./` dropped, percent-decoded,
  NFC; never a scheme, query, fragment or `..`). The file must be under an
  `assetRoots` entry of `gala/repository.json`, a regular file inside that root
  (symbolic links are not followed), and a PNG, JPEG, WebP, AVIF or GIF image
  (the type is read from its bytes; SVG is refused). At most 10 MiB per image,
  2048 distinct images and 256 MiB together (the template's media limits), and,
  because `media[]` cannot say more, 5 MiB per body image and 200 body images
  per document (a hero may be up to 10 MiB). A hero is admitted and becomes
  `frontmatter.hero = {file: {path, sourceDigest}, alt, role}`. New findings,
  both `SOURCE_ERROR`: `MEDIA_REFERENCE_UNRESOLVED` (one per unusable reference,
  all reported together, naming the document and the path) and
  `MEDIA_LIMIT_EXCEEDED`. `CONTENT_MEDIA_UNSUPPORTED` now applies to
  `socialImageRef` only. The preview server serves `.gif`. Requires
  `@rathnasgala2/schemas` 3.3.0 to validate the build input and
  `@rathnasgala2/template` 3.2.0 to render it.
- Appearance attribution: `appearance.json`'s optional `attribution`
  (`{showMadeWith}`) is copied into `build-input.appearance`; absent stays
  absent. The template 3.2.0 footer shows or hides its "Made with Galascribe"
  line by it.
- Prism editions. A `kind: edition` document is kept only when the article its
  `edition.of` slug names is part of the build and `edition.sourceDigest` equals
  the SHA-256 of that article's Markdown body (the text after the closing front
  matter fence, `\r\n` read as `\n`, nothing else changed). Otherwise it is left
  out of the build input with a `WARNING` finding, `EDITION_SOURCE_MISSING` or
  `EDITION_STALE`. A kept edition carries its `edition` front matter into the
  build input, and `@rathnasgala2/template` 3.2.0 renders it on its own route
  beside its article.
- `buildBuildInputFromRepository` accepts an optional `warnings` array that
  receives non-blocking findings. `validate`, `build`, `preview` and the Action
  return them as `findings` on a successful result (`SUCCESS`, exit `0`).

- Reader interactions intake: `gala/modules/interactions.json` is validated
  against `interactions-config:2.0.0` and becomes
  `build-input.modules.interactions` (`{config, apiOrigin, appOrigin}`), with
  origins from `GALA_API_ORIGIN` / `GALA_APP_ORIGIN` (https, or http
  localhost/127.0.0.1 only). Requires `@rathnasgala2/schemas` 3.1.0.
- `THEME_SELECTION_MISMATCH` (`SOURCE_ERROR`, exit 5): repository intake refuses
  when `appearance.json`'s `theme` package differs from `gala.lock.json`'s
  `theme.package`. The finding names both packages; its recovery is "Choose the
  theme again in Galascribe -> Settings -> Appearance, which updates both
  files." Previously the lock was the sole authority and a differing
  `appearance.json` was ignored, giving a silently different theme.
- `src/theme-catalog.js` (exported from the package entry): `THEME_CATALOG`, the
  exact `gala.lock.json` `theme` block for each theme the toolchain ships
  (`theme-default` only; the other four themes are not shipped), plus
  `findThemeCatalogEntry` and `themePackageNameOf`. `test/theme-catalog.test.js`
  keeps it equal to the installed packages and builds with each theme.

### Changed

- The theme catalog lists `theme-default` 3.0.1, `theme-amaze`, `theme-flashy`,
  `theme-minimal` and `theme-zebra` 3.0.0, each with the SHA-256 of its registry
  tarball; the optional `template` peer range starts at 3.2.1.

- Pins schemas 3.0.0, template 3.0.1 and theme-default 3.0.0. The catalog is
  `theme-default` only and states the theme contract version (`theme.json`
  `contractVersion`, 3.0.0) as `contractVersion`, not the package version.

- **PUB-H5:** `template-bridge.js`'s `currentRenderPolicyIdentity` now imports
  `computeRenderPolicyIdentity` from `template`'s public entry point
  (`src/core/index.js`) instead of `src/core/internal/content-security.js`, now
  that the pinned `template@2.1.0` publishes it publicly. The `gala.lock.json`
  test fixture and `theme-bridge.test.js`'s `REAL_THEME` now pin
  `template`/`theme-default` at `2.1.0` to match the sibling checkouts CI
  provides.

### Added

- **PUB-M11:** the manifest declares `"sideEffects": false`, so a bundler can
  tree-shake an unused re-export from this package's barrel entry point instead
  of conservatively retaining the whole thing.
- **PUB-H8:** `package.json` sets `"private": true`, so `npm publish` refuses
  this package structurally instead of relying only on `release.yaml`'s
  exclusion list. `@rathnasgala2/template` is now declared as an optional
  `peerDependencies` entry (`^2.0.0`), so this package's dependency closure is
  honest even though `template` is not yet on the npm registry.
  `workspace-siblings.js`'s `resolveWorkspaceRoot` now refuses its LOCAL-only
  relative sibling default outright when this module is running from inside a
  `node_modules` tree (the shape of an installed dependency) and requires an
  absolute `WORKSPACE_ROOT` in that case, closing the path by which an installed
  copy could `import()` code from outside a consumer's project. `WORKSPACE_ROOT`
  must now be an absolute path when set.

### Changed

- **PUBLISH-S4-6b — the build leaves its two validated fact records next to the
  manifest.** `runBuild` writes `work/build-input.json` (the normalized
  `build-input:2.0.0` the renderer consumed, whose `inputDigest` is the
  manifest's `buildInputDigest`) and `work/theme-contract.json` (the verified
  `theme-contract:2.0.0` of the lock-pinned theme, whose `package` is the lock's
  theme identity). The managed freeze job quotes the reproducible build record's
  `repositoryRootDigest`, `basePath`, `renderPolicy` and `stylingContractDigest`
  from them (DEC-097 section 5); neither is an artifact file. The e2e test
  asserts both.
- **PUBLISH-S4-6a — `destinationCapabilities` is the lock-selected adapter.**
  `normalize/destination-capabilities.js` no longer hard-codes a
  `local-directory` stand-in: `destinationCapabilitiesFromLock` selects the one
  adapter row of the lock's `publisher` closure under the closed DEC-097 section
  3 package-to-id mapping, takes `adapterVersion` from the locked version and
  `adapterDigest` from the locked integrity, and binds `baseUrl` to the
  publication's canonical base (section 5) instead of the retired
  `LOCAL_BASE_URL_STANDIN`. A lock selecting no adapter or two is refused
  (`LOCK_ADAPTER_SELECTION_INVALID`; the lock schema's four-row `publisher`
  closure refuses it first). `deploy-local-directory` takes the destination
  identity's `adapterVersion` from the installed adapter's `ADAPTER_VERSION`.
  `repository-intake.test.js` proves the projection for all three adapters.
- **LOCAL-47:** `deploy-local-directory` no longer passes a raw observed
  `currentGenerationId` (which is `null` on a first publish) as an activation
  fence. Both the kernel fence and the adapter's `expectedCurrentGenerationId`
  are built with `fenceFor(...)`, so a first publish states
  `EXPECT_NOTHING_SERVED` explicitly and is genuinely fenced against a
  destination that turns out to be serving something. The kernel fence also now
  carries `observedGenerationId`, which duty 6 requires, and the invented
  `'none'` placeholder is gone.

### Added

- FOLLOW-UP SUPPLY-CHAIN-JS: `src/workspace-siblings.js`, one shared resolver
  for the LOCAL-only sibling-repository paths `theme-bridge.js` and
  `template-bridge.js` each derived independently by fixed relative depth from
  this package's own file location. `resolveWorkspaceRoot` honours
  `WORKSPACE_ROOT` (DEC-015 name) when set to a non-empty string, falling back
  to the previous fixed relative default (`/Users/anand/ws/galascribe/v2` in
  this workspace's layout) otherwise; `resolveWorkspaceSibling` joins that root
  with a sibling directory name (`template`, `theme-<name>`).
  `template-bridge.js`'s `TEMPLATE_ROOT` and `theme-bridge.js`'s local-sibling
  candidate now both resolve through it, so a single environment variable — set
  once to the directory containing the sibling repositories — makes both bridges
  resolve correctly from a non-default location (a git worktree one level deeper
  than the real checkout, per LOCAL-38) where the fixed relative default cannot
  reach them; a CI checkout with no siblings at all still fails closed, now with
  a clear `WorkspaceSiblingNotFoundError` naming `WORKSPACE_ROOT` instead of a
  raw module-not-found error (`template-bridge.js`'s `importTemplateModule`).
  Added `test/workspace-siblings.test.js` (default resolution, the override, the
  error message) and `test/template-bridge.test.js` (`TEMPLATE_ROOT`'s
  default/override and the fail-closed error, exercised in a child process since
  `TEMPLATE_ROOT` is computed once at module import time from `process.env`).

- S2-T20b: theme package resolution and wiring into `build` (and, by extension,
  `preview` and the Action's `publish` path), so a real theme package's CSS is
  actually rendered into a build's output instead of `renderPublication`'s own
  pre-existing `assets/theme/print.css` default. `src/theme-bridge.js`'s
  `resolveThemeDirectory` resolves `gala.lock.json`'s `packages.theme` pin to an
  on-disk theme package directory in one fixed, documented order: (1) an
  installed `<repositoryDirectory>/node_modules/<theme package>` (the eventual
  real path, once a theme package is an ordinary npm dependency of a real author
  repository), (2) a `GALA_THEME_DIR` override, (3) the LOCAL-only sibling
  checkout `/Users/anand/ws/galascribe/v2/theme-<name>`, resolved relative to
  this package's own file path exactly like `template-bridge.js`'s
  `TEMPLATE_ROOT` — never consulted once step 1 finds a directory, and never a
  path a real Action run outside this workspace can rely on. The first candidate
  directory that exists is verified — its `package.json` `name`/`version` must
  exactly match the lock pin, and its `theme.json` must validate against
  `urn:gala:schema:theme-contract:2.0.0` and carry the matching `package`
  identity — and a candidate that exists but fails verification fails resolution
  closed rather than falling through to the next step. Every failure (no
  candidate found, unreadable/malformed `package.json`/`theme.json`, an identity
  mismatch, or a schema validation failure) is a typed `SOURCE_ERROR` finding
  (`THEME_PACKAGE_NOT_FOUND`, `THEME_PACKAGE_IDENTITY_MISMATCH`,
  `THEME_CONTRACT_IDENTITY_MISMATCH`, `THEME_CONTRACT_INVALID`,
  `THEME_PACKAGE_NAME_INVALID`), mapping to `UNSAFE_INPUT`/exit `5` through the
  existing `findingsFromError`/ `classifyFindings` pipeline — `build` never
  proceeds to `renderPublication` with an unresolved or unverified theme
  directory. The resolved directory is passed as `options.themeDirectory` to
  `renderPublication` (`src/commands/build.js`). Extended the end-to-end test
  (`test/e2e-npx-and-action.test.js`) to assert the fixture repository's
  `@rathnasgala2/theme-default` pin renders `assets/theme/tokens.css`/
  `components.css`/`print.css` byte-equal to the real `theme-default` sibling
  package's own files, and that every generated page's `<head>` links them in
  `theme.json`'s own `cssLayers` order. Added `test/theme-bridge.test.js`
  (resolution-order precedence, every fail-closed path, and a `runBuild`-level
  fail-closed assertion).

- Full S2-T20 implementation: author-repository intake and normalization
  (`repository:2.0.0`/`lock:2.0.0`/`publication:2.0.0`/`author:2.0.0`/
  `navigation:2.0.0`/`appearance:2.0.0`/`content-frontmatter:2.0.0`, fail closed
  with typed findings) into a validated `build-input:2.0.0` document; the `npx`
  subcommands `validate`, `build` and `preview` with DEC-006 exit codes and one
  closed result envelope; `action.yml` with a Node 24 runner entry composing
  normalization -> `renderPublication` -> `publish-kernel` -> the
  `local-directory` adapter; adapter selection that fails closed with
  `TARGET_CAPABILITY_UNAVAILABLE` for `github-pages`/`do-spaces`; a minimal
  deterministic fixture repository and end-to-end tests (`validate` -> `build`
  -> Action-path deploy -> byte-equal served output and generation marker;
  `preview` serving loopback-only and never deploying).

### Changed (from S2-T15's scaffold placeholder)

- `PACKAGE_STATUS.implemented` is now `true`.

### Fixed (independent review of the initial S2-T20 landing)

- Re-derived the author-repository intake from DEC-006 "Portable repository,
  content, extension and local-tool contract", which fixes the layout: the
  discovery bootstrap `gala/repository.json`, the committed lockfile
  `gala.lock.json`, and `publication.json`/`navigation.json`/
  `appearance.json`/`authors/` recommended-nested under `gala/`. Content
  frontmatter is now DEC-006's bounded YAML block (pinned `yaml` 2.9.0, YAML 1.2
  core schema, anchors/aliases/merge keys/duplicate keys/non-string
  keys/non-finite numbers all rejected — `src/normalize/frontmatter.js`),
  replacing the earlier JSON-fence convention DEC-006 explicitly rejects.
  Corrected the module doc comment that had claimed no authoritative layout
  exists. Updated fixtures and tests accordingly.
- Unified every local provenance/destination stand-in on one
  `local-development.invalid`-anchored convention
  (`src/normalize/local-standins.js`).
- Committed `src/bin/cli.js` with the executable bit set (mode 755) so `npm ci`
  does not dirty the working tree.

### Fixed (PUBLISH-STAGE-DIGEST)

- `runBuild` now removes and recreates `outputDirectory`/`workDirectory` before
  rendering, actually enforcing its own documented "writes only into an explicit
  clean output and work directory" contract instead of merely stating it.
  Reusing those directories across two `runBuild` calls (a local author's own
  preview build immediately followed by the Action's own build-then-deploy into
  the same default `.gala/output` — S2 brief section 5's documented flow) left
  `renderPublication`'s post-render output-directory scan picking up the prior
  render's leftover asset files a second time, producing an `artifact-manifest`
  route list with duplicate paths that no longer matched the physical file set
  one to one. The Action's stage/activate composition then (correctly) refused
  the resulting candidate with `STAGE_INTEGRITY_MISMATCH`.
- `buildEpoch` is now recovered deterministically per DEC-097 section 5 (the
  selected `sourceRevision` git commit's committer timestamp, or the documented
  local stand-in `1970-01-01T00:00:00.000Z` outside a real git working tree —
  `src/normalize/source-revision.js`'s new `resolveBuildEpoch`), never the wall
  clock at build time. The prior `new Date().toISOString()` made every
  `buildEpoch`-derived byte (the search index and feed documents) differ between
  two builds of the exact same commit, so a clean rebuild's `artifactDigest` was
  never reproducible.
- Added an end-to-end regression test covering the exact sequence above
  (`runBuild` into a nested, non-root output directory, then `runAction` into
  the same directories, with the real theme resolved) and asserting two
  independent runs produce a byte-identical `artifactDigest`.
- **Follow-up (independent review, blocking):** the directory-cleanliness fix
  above removed `outputDirectory`/`workDirectory` unconditionally, but both are
  caller-controlled (`--output`/`--work`, the Action's
  `output-directory`/`work-directory` inputs, or their
  `<repositoryDirectory>/.gala/{output,work}` defaults) — an `--output .` (or an
  equivalently dangerous ancestor/cwd/home/root value) would have deleted the
  author's own repository. Added `src/build-directory-safety.js`: `runBuild` now
  refuses (typed `SOURCE_ERROR` finding `UNSAFE_BUILD_DIRECTORY`,
  `UNSAFE_INPUT`/exit `5`, nothing removed) before any `rm` when either
  directory equals or is an ancestor of the repository directory, the process's
  current working directory, the home directory or the filesystem root; when
  `outputDirectory` and `workDirectory` are the same path or nested in each
  other; or when a directory already exists, is non-empty, and does not carry
  the `.gala-build-directory` marker a prior `runBuild` call wrote into it
  (written only after `renderPublication` returns, so the marker itself can
  never be swept into a manifest route). Added
  `test/build-directory-safety.test.js` (unit coverage for every refusal plus
  the marker-gated happy repeat-build path).
