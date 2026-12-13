# @rathnasgala2/publish-action

Author-facing publish orchestration entry: GitHub Action plus local `npx`
`validate`/`build`/`preview`.

## Status

Implemented (S2-T20, extended by S2-T20b's theme wiring) and **source-only**:
every workspace package except the adapter protocol and the three destination
adapters is private, `release.yaml` publishes those four through npm trusted
publishing and `source-only.yaml` is verification-only. The publish repository
installs this package's template/theme dependencies from the public registry at
exact versions. This package is the workspace's sole composition root: it
normalizes an author repository into a validated `build-input:2.0.0` document,
resolves and verifies the `gala.lock.json`-pinned theme package (see "Theme
resolution" below), calls `@rathnasgala2/template`'s `renderPublication`, and
drives `@rathnasgala2/publish-kernel` plus the selected
`@rathnasgala2/adapter-*` implementation.

`adapter-github-pages` and `adapter-do-spaces` are themselves fully implemented
(S4-T04/S4-T05) — the gap is in this package's own wiring, not in those
adapters: `assertImplementedAdapter` (`src/adapter-select.js`) only admits
`local-directory` today, and `github-pages`/`do-spaces` selection fails closed
with `TARGET_CAPABILITY_UNAVAILABLE` until S2-T18/S2-T19 wire them into this
composition root.

## Two invocation shapes, one implementation

1. **GitHub Action** (`action.yml`, `runs.using: node24`, entry
   `src/action/run.js`). Inputs: `repository-directory`, `output-directory`,
   `work-directory`, `profile`, `adapter`, `adapter-config-path`. Outputs:
   `result-code`, `manifest-path`, `manifest-digest`, `artifact-directory`,
   `artifact-digest`, `route-count`, `byte-count`. There is no author-supplied
   operation id, challenge id, generation identity or other dynamic managed
   value — those are S4's domain. This is the only path that deploys.
2. **Local `npx`**: `npx @rathnasgala2/publish-action <validate|build|preview>`.
   No `bin` named `gala`, no global executable, no `publish` subcommand — a
   local author previews locally and deploys only through the Action.

Machine output goes to stdout as one closed result envelope (`resultCode`,
`exitCode`, `findings`, plus command-specific fields); human diagnostics go to
stderr. Exit codes follow DEC-006: `0` success, `1` findings, `2` incompatible
contract, `3` conflict, `4` missing dependency, `5` unsafe input, `6` build or
publish failure, `70` redacted internal failure.

| Subcommand | Behavior                                                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `validate` | Read-only, deterministic for the same revision/lock/toolchain. Never mutates.                                                                             |
| `build`    | Writes only into an explicit clean output/work directory. Never edits source or lock. Never deploys.                                                      |
| `preview`  | Builds, then serves the candidate read-only on `127.0.0.1` (port `0`). No deployment, no credential, no network beyond the loopback socket it listens on. |

## Author-repository intake convention

The author-repository layout **is** authoritatively specified by DEC-006
"Portable repository, content, extension and local-tool contract"
(`zz-gala-v2.3_20260909221715.md` lines ~7411-7524, ~7672). DEC-006 fixes
exactly two paths with format-level special meaning — the discovery bootstrap
`gala/repository.json` and the committed resolver output `gala.lock.json` — and
documents a _recommended_ (not required) tree for everything else, which
`src/normalize/repository-intake.js` and this package's fixtures follow:

```text
<repositoryDirectory>/
  gala/
    repository.json        # repository:2.0.0 (the fixed discovery path)
    publication.json        # publication:2.0.0
    navigation.json          # navigation:2.0.0
    appearance.json            # appearance:2.0.0
    authors/*.json               # author:2.0.0, one per file
  gala.lock.json                   # lock:2.0.0 (the fixed lockfile path)
  content/*.md                       # bounded YAML frontmatter + Markdown
  gala/theme-pages/about.md          # the About page, a content document (mandatory)
  gala/theme-pages/contact.md        # the contact form introduction, plain Markdown (optional)
```

`repository.json`'s own `publication`/`navigation`/`appearance` fields still
carry the actual repository-relative paths (DEC-006: "Everything else ... is
referenced from the bootstrap manifest using repository-relative paths"); this
package reads whatever those fields name.

Content is UTF-8 Markdown with a bounded YAML frontmatter block, delimited by
`---` fence lines (DEC-006 line ~7503: "Content uses UTF-8 Markdown with a
bounded YAML frontmatter block"; DEC-006 line ~7672 explicitly considered and
rejected a JSON-fence alternative: "JSON configuration plus constrained YAML
frontmatter supplies one deterministic contract").
`src/normalize/frontmatter.js` parses it with the pinned `yaml` 2.9.0 parser
(the same version `@rathnasgala2/schemas`/`schema` already pin) restricted to
DEC-006's constrained subset — the YAML 1.2 **core** schema, with anchors,
aliases, merge keys, duplicate keys, non-string keys and non-finite numbers all
rejected before the parsed frontmatter is schema-validated against
`content-frontmatter:2.0.0`.

A content file may carry the optional `publishAfter` member (`YYYY-MM-DD`,
schemas 3.19.0), which Galascribe's staggered release puts on a `status: draft`
file. Intake only checks its shape. A draft that carries it is accepted and,
like every draft, is not built in publish mode; the member is never copied into
`build-input.content[].frontmatter`, so a file that still carries it after it is
published builds exactly as without it. A value that is not `YYYY-MM-DD`-shaped
is a schema refusal naming the file.

Every authored document is schema-validated with `@rathnasgala2/schemas` before
use. Every authored Markdown body is normalized exactly once through
`template`'s `normalizeAuthoredMarkdown` (DEC-097 section 5's division of
labour). See `repository-intake.js`'s own documentation for the deliberate,
explicitly rejected scope reductions (no `publication.profile`/`footerCard`, no
`publication.contactRef`, no `appearance` font assets — every one fails closed
with a typed finding rather than being silently dropped) — those are this
package's own scope decisions, not a DEC-006 shortfall. Content images (body
images and `hero`), the `appearance` attribution switch, Prism editions and the
publication's policy pages are supported; they are described below.

A minimal deterministic fixture repository lives at
`test/fixtures/minimal-repository` and is exercised end to end by
`test/e2e-npx-and-action.test.js` (`validate` -> `build` -> Action-path deploy
to a temp `local-directory` root, byte-equal served output, generation marker
present) and `test/repository-intake.test.js` (near-complete coverage of the
normalization step's fail-closed paths).

## Consuming `@rathnasgala2/template`

`v2/template` is a full sibling repository with its own independently installed
`node_modules` (including its own copy of `@rathnasgala2/schemas`). Adding it as
an npm `file:` dependency of this workspace would make `npm ls`/`cyclonedx-npm`
(this workspace's SBOM generator) crawl into that foreign `node_modules` tree
and report an unrelated "invalid" package there — the same friction point
`packages/adapter-local-directory/test/e2e-kernel-template.test.js` documents.
This package instead resolves `v2/template`'s package root directly from
`src/template-bridge.js`'s own file path and dynamically imports its published
entry (`src/core/index.js`) — the second option the task packet sanctions — so
the SBOM gate stays clean. The current render-policy identity is never
hard-coded here: `currentRenderPolicyIdentity()` calls the template's public
`computeRenderPolicyIdentity()`, so it follows whatever production
Content-Security-Policy the template ships (which always allows
`https://api.galascribe.com` in `connect-src`, and appends a non-production
`GALA_API_ORIGIN` for the local stack).

## Content images

Intake checks every repository file that a document refers to as an image, so
the renderer can process it. A document that is part of the build (a draft is
part of it only in candidate mode; an archived document or a dropped edition
never is) refers to an image in two ways: a Markdown image in the body,
`![alt](assets/content/photo.png)`, or the front matter `hero`
(`{path, alt, role}`). Intake emits:

- for each body image, an entry in that document's **`content[].media[]`**:
  `{path, sourceDigest, mediaType, byteLength}`. `sourceDigest` is `sha256:` and
  64 hex digits of the file, `mediaType` is `image/png`, `image/jpeg`,
  `image/webp`, `image/avif` or `image/gif` as recognized from the file's first
  bytes (never from its name), `byteLength` its size. Entries are distinct and
  ordered by the UTF-8 bytes of `path`; `media` is present only on a document
  that has at least one body image, so a repository without images builds
  exactly the input it always did. This is the inventory the template resolves
  the body's `<img src>` against.
- for a hero,
  `content[].frontmatter.hero = {file: {path, sourceDigest}, alt, role}` (a hero
  is not in `media[]`; the renderer reads it from `hero.file`).

The bytes are not copied into the build input: the sandbox mounts the repository
read-only and the template's media pipeline reads each file from there, refusing
it when it does not hash to the digest listed.

Body images are read from the sanitized HTML that `normalizeAuthoredMarkdown`
produces, so intake and the renderer see the same `<img src>` strings, and each
`src` becomes a path by the renderer's own rule
(`template/src/core/internal/media/content-images.js`): entities decoded; a
scheme, a protocol-relative `//`, a query, a fragment or a backslash never
resolves; one leading `/` or `./` is dropped (a path is relative to the
repository root, never to the document's directory); the rest is percent-decoded
and Unicode-NFC-normalized; an empty, `.` or `..` segment never resolves. So
`assets/my%20pic.png`, `./assets/my%20pic.png` and `/assets/my%20pic.png` all
name the file `assets/my pic.png`. An external address (`https://...`) has its
`src` removed by the sanitizer, so it is reported as an image with no repository
path. A hero `path` is used exactly as written, so it must already be the final
path: no scheme, `/`, `./`, `..`, `?`, `#`, `%` or backslash.

**The file must be under an `assetRoots` entry** of `gala/repository.json`, be a
regular file, and stay inside that root after resolving directory symbolic links
(a symbolic link is never followed). It must start with the signature of a PNG,
JPEG, WebP, AVIF or GIF image; SVG is refused.

| Code                         | Severity       | Meaning                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MEDIA_REFERENCE_UNRESOLVED` | `SOURCE_ERROR` | A reference cannot be used. One finding per reference, all reported together in reading order, each naming the document and the path; `evidence.reason` is `NO_SOURCE`, `EXTERNAL_ADDRESS`, `NOT_A_REPOSITORY_PATH`, `OUTSIDE_ASSET_ROOTS`, `FILE_MISSING`, `NOT_A_REGULAR_FILE` or `UNSUPPORTED_FORMAT`.                                                            |
| `MEDIA_LIMIT_EXCEEDED`       | `SOURCE_ERROR` | One image over 10 MiB (`evidence.limit` `IMAGE_BYTES`); a body image over 5 MiB (`BODY_IMAGE_BYTES`; a hero may be up to 10 MiB); more than 2048 distinct images (`IMAGE_COUNT`); more than 256 MiB of source bytes together (`TOTAL_BYTES`); or more than 200 distinct body images in one document (`DOCUMENT_IMAGES`). Judged only when every reference is usable. |

The 10 MiB, 2048 and 256 MiB limits are `template`'s
(`src/core/internal/media/limits.js`). The 5 MiB and 200 are `build-input`'s own
bounds for an entry of `media[]` (`byteLength` of an image, and the length of
the array), so a body image is held to the smaller of 5 MiB and the template's
10 MiB; a hero is not in `media[]` and may be up to 10 MiB.
`test/content-media.test.js` keeps every number equal to the template's or to
the installed schema's. The template applies its own, stricter decode ceilings
(dimensions, pixel count) when it reads the file.

## Search and social images

Four single-file references are checked exactly like a hero (a path from the
repository root, under a declared asset root, a regular file, a PNG, JPEG, WebP,
AVIF or GIF image within the limits; SVG is refused) and digested, and become a
build-input `{path, sourceDigest}`:

| Authored                             | Build input                |
| ------------------------------------ | -------------------------- |
| `publication.json` `defaultImageRef` | `publication.defaultImage` |
| `appearance.json` `brandMark`        | `appearance.brandMark`     |
| `appearance.json` `wordmark`         | `appearance.wordmark`      |
| author `avatarRef`                   | `authors[].avatar`         |
| content `socialImageRef`             | `frontmatter.socialImage`  |

`publication.json` `crawlers` (`{"ai": "allow" | "block"}`) and content `seo`
(`title`, `description`, `canonicalUrl`, `noindex`) are copied through; the
schemas validate their members. A problem is a `SOURCE_ERROR` finding whose code
is the stem plus a suffix: stems `PUBLICATION_DEFAULT_IMAGE`,
`APPEARANCE_BRAND_MARK`, `APPEARANCE_WORDMARK`, `CONTENT_SOCIAL_IMAGE`,
`AUTHOR_AVATAR` (the author photo; `AUTHOR_AVATAR_UNSUPPORTED` no longer
exists); suffixes `_MISSING` (no such file), `_UNSUPPORTED_TYPE` (not a raster
image, SVG included) and `_UNRESOLVED` (outside an asset root, not a regular
file, a malformed path). The size limits above apply to them too.
`publication.contactRef` is still refused, now with
`PUBLICATION_CONTACT_UNSUPPORTED`; `appearance.fontAssetRefs` keeps
`APPEARANCE_MEDIA_UNSUPPORTED`. `CONTENT_MEDIA_UNSUPPORTED` and
`PUBLICATION_CONTACT_OR_DEFAULT_IMAGE_UNSUPPORTED` no longer exist.

## Theme pages

`gala/theme-pages/` holds the pages every publication must have. The About page
is `gala/theme-pages/about.md`, a content document (front matter, `kind: page`,
`slug: about`) read in the same pass as `content/*.md` and published at
`/about`; its `sourcePath` is the theme-pages path. A missing file fails closed
with `THEME_PAGE_MISSING` (location `gala/theme-pages/about.md`). The Terms and
Privacy bodies below live in the same folder.

## Policy pages

`publication.json`'s optional `policies` names a Terms page and a Privacy page,
each a title and the repository path of a Markdown file:

```json
"policies": {
  "terms": { "title": "Terms", "body": "gala/theme-pages/terms.md" },
  "privacy": { "title": "Privacy", "body": "gala/theme-pages/privacy.md" }
}
```

Both pages are required when `policies` is present, and the schema refuses any
other member. The schema also requires each `body` to end in `.md` and refuses
any other name first, as a schema failure naming `publication.json`; intake
checks the extension again as a defence in depth. Intake reads each file whole
and renders it exactly as it renders a content body
(`normalizeAuthoredMarkdown`, the current render policy identity, `text/html`
and the same digests), then sets
`build-input.policies = {terms: {title, body}, privacy: {title, body}}`, where
each `body` is a `renderableBody` whose `sourcePath` is the path as authored. A
policy page is not a content record: it has no front matter, is not in
`content[]` and is never an edition source. A file may be at most 131072 bytes
(the API's reader cap, which the contract carries as the same limit) and must
hold something other than whitespace. It also cannot contain images: a policy
body has no media inventory, so a page whose rendered body has an `<img>`
element is refused. Without `policies` there is no `policies` member. Intake
requires `@rathnasgala2/schemas` 3.16.0 or later.

| Code                            | Severity       | Meaning                                                                                                                                                   |
| ------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POLICY_BODY_MISSING`           | `SOURCE_ERROR` | The path does not exist (a dangling symbolic link included) or is not a regular file: a directory, or a symbolic link that points inside the repository.  |
| `POLICY_BODY_UNSUPPORTED_TYPE`  | `SOURCE_ERROR` | The path does not end in `.md`, or the file's real location is outside the repository root (a symbolic link to an existing file outside it is this code). |
| `POLICY_BODY_TOO_LARGE`         | `SOURCE_ERROR` | The file is more than 131072 bytes; `evidence.bytes` is its size and `evidence.maxBytes` the limit.                                                       |
| `POLICY_BODY_EMPTY`             | `SOURCE_ERROR` | The file is empty or contains only whitespace.                                                                                                            |
| `POLICY_BODY_IMAGE_UNSUPPORTED` | `SOURCE_ERROR` | The rendered body contains an image (`evidence.images` counts them); remove it.                                                                           |

Both pages are checked and every problem is reported together; each finding's
`evidence` carries `policy` (`terms` or `privacy`) and `path`.

## Listing, AI rights, performance and removal date

Schemas 3.25.0 adds optional members that intake copies through unchanged (the
schemas validate their members) so the template can use them:

- `publication.json` `listing` (`{"pageSize": 1 to 50}`; absent means 10 posts
  per listing page), `aiRights` (`{"search", "training", "licenseUrl"?}`; when
  present it wins over `crawlers.ai`) and `performance` (size budgets).
- Post front matter `deleteDate` (`YYYY-MM-DD`): once the build date reaches it,
  the post leaves every listing, feed, sitemap and search index and its address
  shows a removed-post notice. The build date is the commit time of the build.

Absent members stay absent in the build input.

## Audience settings

Schemas 3.22.0 adds four optional repository members that intake carries into
the build input for the template:

- `publication.json` `sharing` (`{"targets": [...]}`, 0 to 11 unique targets in
  display order). Absent means the Copy link button only; an empty list means no
  share buttons. Copied to `build-input.publication.sharing`.
- `publication.json` `newsletter`, either the link-out `{url, title, text}`
  (with an optional `"mode": "link"`) or the Galascribe newsletter
  `{"mode": "galascribe", title, text, "emailContent": "card" | "full", "replyToOwner": boolean}`.
  Copied as authored to `build-input.publication.newsletter`.
- `publication.json` `contactForm`
  (`{"enabled": boolean, "fields": {"website": boolean, "phone": boolean}}`),
  copied to `build-input.publication.contactForm`.
- `gala/modules/interactions.json` `follows` (`{"enabled": boolean}`; absent
  means off) travels inside the embedded interactions config at
  `build-input.modules.interactions.config.follows`.

Intake copies these members one by one, and the schemas refuse every other
member of `publication.json` and `interactions.json` first, as a schema failure
naming the file, so an unknown member never reaches the build.

When `publication.json` has a `contactForm`, the optional
`gala/theme-pages/contact.md` is read whole and set as
`build-input.publication.contactForm.intro`, a `renderableBody` rendered exactly
like a policy body (plain Markdown, no front matter, never in `content[]`; its
`sourcePath` and `sourceDigest` put the file in the source closure). An absent
or whitespace-only file leaves `intro` out and the template shows its default
introduction; a `contact.md` with no `contactForm` is not read. An unusable file
is refused: `CONTACT_INTRO_MISSING` (a dangling link or a non-regular entry),
`CONTACT_INTRO_UNSUPPORTED_TYPE` (outside the repository),
`CONTACT_INTRO_TOO_LARGE` (more than 131072 bytes, with `evidence.bytes` and
`evidence.maxBytes`) and `CONTACT_INTRO_IMAGE_UNSUPPORTED` (an `<img>` in the
rendered body). Intake requires `@rathnasgala2/schemas` 3.22.0 or later.

## Listen audio

Schemas 3.26.0 adds the "Listen" feature (an audio version of a post). Intake
carries two members into the build input:

- `publication.json` `listen` (`{"enabled": boolean}`; absent means off) becomes
  `build-input.publication.listen`, **always present**: `{"enabled": false}`
  when the member is absent.
- An article's front matter `listen` (`{audio, durationSeconds, format}`, all
  three required) becomes `content[].frontmatter.listen`. `audio` is a
  repository path ending in `.mp3` or `.m4a`; `durationSeconds` (1 to 10800) and
  `format` (`conversation`, `narration`, `debate` or `skit`) are copied as
  written. In the build input `audio` is the checked file,
  `{sourcePath, mediaType, bytes, sha256}`: `mediaType` is `audio/mpeg` or
  `audio/mp4`, `bytes` the size and `sha256` the digest (`sha256:` and 64 hex
  digits) of the file. A post without the member has no `listen`.

The audio file is checked like an image (see "Content images"): a path from the
repository root used exactly as written, under an `assetRoots` entry, a regular
file whose real location is still inside that root, never a symbolic link. The
bytes decide the format, never the name: `ID3` at offset 0, or an MPEG audio
frame sync (`0xFFE`: `0xFF` and then three set bits) in the first two bytes, is
MP3 (`audio/mpeg`); an `ftyp` box at offset 4 is M4A (`audio/mp4`). The name
must agree (`.mp3` for MP3, `.m4a` for M4A, in lower case as the schema writes
them). The bytes stay on disk for the template; `bytes` and `sha256` describe
the file as intake read it. A file that two posts name is checked and digested
once. Only documents that are part of the build are looked at.

Audio has limits of its own, counted apart from the images: 25 MiB for one file
and 512 MiB of audio for the whole publication (each distinct file counted
once). A problem is a finding with the image codes and `evidence.origin`
`listen` and `evidence.pointer` `/listen/audio`, reported together with any
image problem:

- `MEDIA_REFERENCE_UNRESOLVED`, with `evidence.reason` one of
  `NOT_A_REPOSITORY_PATH`, `EXTERNAL_ADDRESS`, `OUTSIDE_ASSET_ROOTS`,
  `FILE_MISSING`, `NOT_A_REGULAR_FILE`, `UNSUPPORTED_FORMAT` (an empty file,
  bytes that are neither MP3 nor M4A, or a name that ends in neither `.mp3` nor
  `.m4a`) or `EXTENSION_MISMATCH` (an `.mp3` that holds M4A, or the other way
  round).
- `MEDIA_LIMIT_EXCEEDED`, with `evidence.limit` `AUDIO_BYTES` (one file over 25
  MiB) or `AUDIO_TOTAL_BYTES` (more than 512 MiB together). Judged only when
  every reference is usable.

Intake requires `@rathnasgala2/schemas` 3.26.0 or later; the Listen markup and
script come from template 4.8.0. `packages/adapter-do-spaces` serves `.mp3` and
`.m4a` objects as `audio/mpeg` and `audio/mp4` from its next release.

## Recommendations, file blocks and comment likes

Schemas 3.32.0 and template 4.14.0 add three things intake has to carry:

- `publication.json` `recommendations` (at most 24 of
  `{url, title, description?, addedOn?}`; absent means none) is copied member by
  member into `build-input.publication.recommendations`. Absent stays absent.
  The template renders them on the About page and publishes
  `/.well-known/recommendations.json`.
- A Galascribe-mode `newsletter` is copied whole, so its optional `welcome`
  (`{subject, body}`) and `afterSignupUrl` ride with it, and the embedded
  `interactions.json` config is copied whole, so `comments.likes` rides with it.
  The schemas refuse any member they do not know before anything is copied.
- A `file` block in a document body (a fenced block whose info string is `file`
  and whose body has `path` and `title`) names a PDF. Intake finds the blocks in
  the sanitized HTML (`<figure class="g-file" data-gala-block="file"><a href>`,
  which only a well-formed block produces), reads the path by the body-image
  rule and checks the file like an image (see "Content images"): under an
  `assetRoots` entry, a regular file, never a symbolic link. The name must end
  in `.pdf` and the bytes must open with `%PDF-`; the name is never trusted for
  the format. Each distinct file becomes an entry of its document's `media[]`,
  `{path, sourceDigest, mediaType: "application/pdf", byteLength}`, merged with
  the document's image entries and ordered by the UTF-8 bytes of the path, which
  is the inventory the template resolves the block's link against. A malformed
  block is an ordinary code block and names no file.

A PDF may be at most 10 MiB (the template's `MAX_CONTENT_FILE_BYTES` and the
schema's bound), and a document's `media[]` at most 200 entries, counting images
and PDFs together. A problem is a finding with the image codes and
`evidence.origin` `file`, reported together with any image or audio problem:

- `MEDIA_REFERENCE_UNRESOLVED`, with `evidence.reason` one of
  `NOT_A_REPOSITORY_PATH`, `EXTERNAL_ADDRESS`, `OUTSIDE_ASSET_ROOTS`,
  `FILE_MISSING`, `NOT_A_REGULAR_FILE` or `UNSUPPORTED_FORMAT` (an empty file,
  bytes that are not a PDF, or a name that does not end in `.pdf`).
- `MEDIA_LIMIT_EXCEEDED`, with `evidence.limit` `FILE_BYTES` (one file over 10
  MiB) or `DOCUMENT_IMAGES` (more than 200 images and files in one document).
  Judged only when every reference is usable.

A `file` block in a page body that has no `media[]` (the profile, the footer
card and the policy pages) is not inventoried here; the template fails that
build with `MEDIA_REFERENCE_UNRESOLVED`. Intake requires `@rathnasgala2/schemas`
3.32.0 or later.

## Appearance attribution

`gala/appearance.json`'s optional `attribution` (`{"showMadeWith": boolean}`; an
absent `attribution` means the "Made with Galascribe" mark is shown) is copied
into `build-input.appearance.attribution`. Absent stays absent.

## Prism editions

A document with `kind: edition` (normally `content/<slug>.edition.<kind>.md`) is
a shorter or longer rendering of one article. Its `edition` front matter
(`{of, kind, sourceDigest, generation, approvedAt}`) names the article by slug
(`of`) and records which text of that article it was made from (`sourceDigest`).
Intake keeps an edition only when both still hold:

| Situation                                                      | Result                                                           |
| -------------------------------------------------------------- | ---------------------------------------------------------------- |
| no article of this build has the slug `edition.of`             | edition dropped, warning `EDITION_SOURCE_MISSING`                |
| the article's body no longer digests to `edition.sourceDigest` | edition dropped, warning `EDITION_STALE`                         |
| both hold                                                      | edition kept, with its front matter (`kind: edition`, `edition`) |

The article is looked for among the documents _of this build_: a draft (outside
candidate mode) or an archived article is not part of it, so its edition is
dropped rather than published without an original. When two articles share a
slug (the same post in two languages) the one in the edition's `language` is
chosen. A dropped edition is not looked at any further (its authors and images
are not checked) and never fails the build; a kept edition is held to the same
rules as any document.

**The digest rule.** `edition.sourceDigest` is the SHA-256 of the UTF-8 bytes of
the article's _Markdown body_: the text of the article's file after the closing
`---` line of its front matter, with each `\r\n` read as `\n`, and nothing else
changed. Leading and trailing newlines count (the editor writes exactly one
trailing newline); the front matter does not, so retitling or retagging an
article keeps its editions fresh while any edit to the body makes them stale. It
is not the digest of the rendered HTML and not `bodyDigest`. The schema writes
it as `sha256:` and 64 lowercase hex digits; intake compares the hex digits, so
a bare 64-digit spelling would name the same digest. The API computes the same
value from the body that its content document parser returns (the parser reads
`\r\n` as `\n` before it splits the front matter off, which is where the `\r\n`
rule comes from).

**Warnings.** `buildBuildInputFromRepository` takes an optional `warnings` array
and pushes the non-blocking findings (severity `WARNING`) onto it; `validate`,
`build` and `preview` return them as `findings` on a successful result
(`resultCode` `SUCCESS`, exit `0`), and the CLI also prints them to stderr, so
they appear in the build log of the managed workflow.

## Reader interactions module

When `<repository.json "modules">/interactions.json` (normally
`gala/modules/interactions.json`) exists, intake validates it against
`urn:gala:schema:interactions-config:2.0.0` (a failure is a build error naming
the file and the failing rule; reaction `key` and `order` uniqueness, which JSON
Schema cannot express, is checked by intake) and sets
`build-input.modules.interactions = {config, apiOrigin, appOrigin}`. With no
file, `modules` stays `{}`.

| Variable          | Default                      | Rule                                                                      |
| ----------------- | ---------------------------- | ------------------------------------------------------------------------- |
| `GALA_API_ORIGIN` | `https://api.galascribe.com` | https origin, or http `localhost`/`127.0.0.1`; no path, query or fragment |
| `GALA_APP_ORIGIN` | `https://app.galascribe.com` | same                                                                      |

The managed workflow passes `GALA_API_ORIGIN` from its `gala_api_origin` input,
and `scripts/sandbox-build.sh` forwards both variables into the sandbox.

## Platform sharing list

Intake makes one extra network call: `GET <api origin>/v2/public/sharing` (no
auth, `Accept: application/json`, 5 s timeout, one retry), where the API origin
is the interactions module's `apiOrigin` (`GALA_API_ORIGIN`, default
`https://api.galascribe.com`). `build-input.publication.sharing.targets` is
always present: the site's `publication.sharing.targets` limited to the platform
`networks` catalogue (order kept), or the platform `defaults` when the site has
no `sharing` member; `reddit.community` and `x.via` are copied when non-empty.
If the call fails or the document is malformed, the site's own targets (else
`["copy-link"]`) are used and a `SHARING_DEFAULTS_UNAVAILABLE` warning is
reported; the build does not fail.

## Analytics module

When `<repository.json "modules">/analytics.json` (normally
`gala/modules/analytics.json`) exists, intake validates it against
`urn:gala:schema:analytics-config:2.0.0` (a failure is a build error naming the
file and the failing rule; the schema is closed, so there are no further checks)
and sets `build-input.modules.analytics = {config}`. With no file there is no
`analytics` member. Intake requires `@rathnasgala2/schemas` 3.16.0 or later.

## Theme resolution (S2-T20b)

`gala.lock.json`'s `theme` entry (`buildInput.packages.theme`, the sole
authority for the theme selection) names a real theme package
(`@rathnasgala2/theme-<name>@<version>`). This workspace installs all six
generation-4 themes (all at 4.2.0) and template 4.7.0 from the public registry.
`src/theme-bridge.js`'s `resolveThemeDirectory` locates the selected theme
package directory on disk, in this fixed order — the first candidate directory
that actually exists wins:

1. **Installed package** —
   `<repositoryDirectory>/node_modules/<theme package name>`. This is the
   author-owned override when an author repository declares the theme package.
2. **`GALA_THEME_DIR` override** — an absolute or cwd-relative path to an
   extracted theme package directory.
3. **LOCAL-only sibling checkout** —
   `/Users/anand/ws/galascribe/v2/theme-<name>` (the unscoped remainder of the
   pinned package name), resolved relative to this package's own file path
   exactly like `template-bridge.js`'s `TEMPLATE_ROOT`. This is a
   workspace-layout convenience for local-first delivery (LOCAL-4), never a path
   a real Action run outside this exact workspace layout can rely on, and it is
   **never** consulted once step 1 already found an installed package.

On a runner the sandbox sets `WORKSPACE_ROOT` to the toolchain's
`node_modules/@rathnasgala2`, so step 3 finds the themes the toolchain root
installs (`src/theme-catalog.js` lists them with the lock block each needs).
Repository intake also refuses with `THEME_SELECTION_MISMATCH` when
`appearance.json`'s theme package differs from the lock's.

Once a candidate directory is found, it is verified before ever being handed to
`renderPublication`: its own `package.json` `name`/`version` must exactly match
the lock-pinned `theme.package`/`theme.version`, and its own `theme.json` must
validate against `urn:gala:schema:theme-contract:2.0.0` with
`@rathnasgala2/schemas`' `validateGalaDocument` and carry the matching `package`
identity (`"<name>@<version>"`). A candidate directory that exists but fails
either check fails resolution closed — it does **not** fall through to the next
step, since an existing-but-wrong theme package is a finding, not a reason to
keep searching. Every failure (no candidate found, an unreadable/malformed
`package.json`/`theme.json`, an identity mismatch, or a schema-validation
failure) is a typed `SOURCE_ERROR` finding, which
`findingsFromError`/`classifyFindings` map to `UNSAFE_INPUT`/exit `5`: `build`
(and therefore `preview` and the Action's `publish` path, both of which call
`build` internally) never renders with an unresolved or unverified theme
directory.

The resolved, verified directory is passed as `options.themeDirectory` to
`@rathnasgala2/template`'s `renderPublication` (`src/commands/build.js`), which
copies the theme's declared stylesheets (and any declared passive assets) into
the candidate output's `assets/theme/` and links them, in `cssLayers` order, in
every generated page's `<head>` (see `v2/template`'s README, S2-T12 section, for
that consuming side's own path-containment and `basePath`-joining guarantees).
The catalog test checks every row against the lockfile's registry resolution.
The fixture repository's `gala.lock.json` pins
`@rathnasgala2/theme-default@4.2.0`; `test/e2e-npx-and-action.test.js` asserts
the rendered `assets/theme/tokens.css`/`components.css`/`print.css` are
byte-equal to the installed `theme-default` package's own files, and that the
rendered `<link>` order matches `theme.json`'s `cssLayers`.

## Sibling-repository resolution and `WORKSPACE_ROOT` (FOLLOW-UP SUPPLY-CHAIN-JS)

`src/template-bridge.js`'s `TEMPLATE_ROOT` and `src/theme-bridge.js`'s
LOCAL-only sibling-checkout candidate both resolve a sibling repository
(`v2/template`, `v2/theme-<name>`) through one shared helper,
`src/workspace-siblings.js`. By default both resolve the fixed relative path
from this package's own file location (`packages/publish-action/src/` ->
`../../../../` -> `v2/`), unchanged from before this helper existed. Setting
`WORKSPACE_ROOT` (the DEC-015 name for this override) to the directory
containing the sibling repositories makes both resolve as
`<WORKSPACE_ROOT>/template` / `<WORKSPACE_ROOT>/theme-<name>` instead — the fix
for running from a location where the fixed relative default cannot reach the
siblings, such as a git worktree one level deeper than the real checkout
(LOCAL-38: `WORKSPACE_ROOT=/Users/anand/ws/galascribe/v2` from a worktree under
`v2/.worktrees/<name>`). The reusable workflow and repository CI instead set
`WORKSPACE_ROOT` to `<toolchain>/node_modules/@rathnasgala2`, where
`npm ci --ignore-scripts` installs the committed template and themes. A missing
package fails closed with a `WorkspaceSiblingNotFoundError` that names
`WORKSPACE_ROOT` in its message rather than a raw module-not-found error.
`GALA_THEME_DIR` (theme-bridge step 2) is unaffected and still takes precedence
over the `WORKSPACE_ROOT`-resolved local-sibling step for a theme-package
override that is not itself a `v2/theme-<name>` sibling checkout.
`test/theme-bridge.test.js` covers the resolution-order precedence and every
fail-closed path.

## Adapter releases and the artifact catalog

`src/adapter-artifact-catalog.js` admits, per adapter package, the INSTALLED
release row (`ADAPTER_ARTIFACT_CATALOG`, the version the workspace installs and
runs) and at most one PREVIOUS release row (`ADAPTER_PREVIOUS_RELEASES`). Intake
and freeze accept a lock adapter row that byte-equals any admitted row; the
deploy job runs the installed adapter whatever admitted version the lock pins
and journals `lockedAdapterVersion` next to `installedAdapterVersion`. An
adapter release must therefore keep the prior release admitted, or every
existing lock becomes unpublishable until it moves. Before the release, in the
same commit as the version bump, run
`scripts/release/update-adapter-catalog.mjs catalog` with the SHA-256 of the
deterministic local `npm pack`: it makes the new version the installed row and
moves the old installed row into the previous list (one previous row per
package; repeating the same release changes nothing). Then
`.github/workflows/release.yaml` runs the repository gate (which proves the
catalog digest equals the pack), publishes, and proves the registry tarball
equals the same pack. The order of the whole release is in the repository
README's "Releasing an adapter". Never edit the installed row by hand to publish
a new release.

## Provenance

`options.provenance` (`builder`, `repositoryCoordinate`, `workflowIdentity`,
`buildToolVersions`) is built from real installed package versions
(`src/normalize/package-identity.js`, `src/normalize/provenance.js`).
`repositoryCoordinate`/`workflowIdentity` come from the real GitHub Actions
environment when present (`GITHUB_REPOSITORY`, `GITHUB_WORKFLOW_REF`,
`GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT`), or a documented, pattern-shaped local
stand-in otherwise — never fabricated as an official run. The theme identity in
`buildToolVersions` is sourced from `lock.json`'s `theme` entry
(`buildInput.packages.theme`); there is no separate "theme" input.

## Commands

```sh
npm run typecheck --workspace packages/publish-action
npm test --workspace packages/publish-action
```

## Governing documents

- [Slice brief S2: author-owned publication](../../orchestration/slice-briefs/S2-author-owned-publication.md),
  section 5 (`publish-action`)
- [DEC-097](../../orchestration/decisions/DEC-097-mvp-composition-build-and-deployment-contract-closure.md)
- [WORKSPACE.md](../../orchestration/WORKSPACE.md)
