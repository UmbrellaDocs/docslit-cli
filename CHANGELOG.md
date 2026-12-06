# Changelog

All notable changes to docslit are listed here. Newest versions are at the top.

---

## Unreleased

### Security

- **Fewer third-party packages.** Installing docslit now pulls in 156 packages instead of 304. The dev server, live reload, file watching, file helpers, terminal colours, git access, OpenAPI `$ref` resolution and OpenAPI overlays use Node.js built-ins and small modules in this repository instead of `express`, `ws`, `chokidar`, `fs-extra`, `picocolors`, `isomorphic-git`, `@redocly/openapi-core` and `openapi-overlays-js`. FlexSearch is bundled into the package at publish time and is no longer installed.
- **Locked dependency versions.** The published package includes an `npm-shrinkwrap.json`, so `npm install docslit` installs exactly the dependency versions that were tested, instead of the newest versions that match each range on the day. Direct dependencies are also pinned to exact versions. pnpm, Yarn and Bun ignore the shrinkwrap and still use the pinned direct versions.
- **Signed releases.** Releases are published to npm from GitHub Actions with trusted publishing, so each version carries a provenance statement linking it to the source commit and build. Check it on npmjs.com ("Built and signed on GitHub Actions") or with `npm audit signatures`.

### Changes

- **Versioned docs and git dates use the `git` command.** Building versions from branches and reading last-modified dates from history now need `git` on the `PATH`. Without it, version branches are skipped and dates fall back to file modification times. Dates come from one `git log` pass, so large sites build faster, and they now work when the project is a subfolder of a repository.
- **Remote `$ref`s in OpenAPI specs are no longer downloaded.** References within the spec and to other local files work as before. A `$ref` to a URL now fails the build with instructions: bundle the spec into one file first (for example `npx @redocly/cli bundle openapi.yaml -o openapi.bundled.yaml`) and point `openapi` in `docslit.json` at the bundled file. `$ref` text inside example, default, const and enum values is now left as data instead of failing the build.
- **OpenAPI overlay targets follow RFC 9535 JSONPath.** `[-1]` selects the last item (it used to select nothing), and a filter such as `[?@.required]` matches when the field exists, even if it is `false` (it used to require a truthy value). An overlay action with an invalid target is reported and skipped instead of stopping the build.

### Security

- **Content Security Policy.** Set `"build": { "csp": true }` to give every page a strict `script-src` policy: the site's own files, a SHA-256 hash for each inline script on the page, and the origins of external scripts the page links. No `'unsafe-inline'` is needed. Add origins that third-party scripts load from with `"csp": { "scriptSrc": [...] }`. See the README's Content Security Policy section.
- **No inline event handlers.** Pages no longer use `onclick=` and similar attributes; the header, sidebar, search, accessibility panel, PDF menu, version and language pickers are wired by event delegation, as offline builds already were. As a side effect, Ctrl/Cmd-clicking a sidebar link or the previous/next buttons now opens the page in a new tab.

### Performance

- **Long-lived caching for page assets.** Pages now load content-hashed copies of the stylesheet, scripts and Lit from a `docslit-assets/` folder (for example `docslit-assets/docslit-core.3f9a1c22b0.js`). A changed file always gets a new name, so the generated `_headers` (Netlify, Cloudflare Pages) and `vercel.json` tell browsers and CDNs to keep these files for a year without checking for updates. Returning visitors no longer revalidate every asset on every page. `docslit.css`, `docslit-app.js`, `docslit.js` and `docslit-vendor/` are still written under their usual names for anything that links them directly.

- **Self-hosted theme fonts.** Built sites serve their theme's fonts (Inter, JetBrains Mono, Roboto, Roboto Mono, Source Serif 4, IBM Plex Sans, IBM Plex Mono) from `docslit-assets/` instead of Google Fonts, so pages make no third-party font requests and share no visitor data with Google. Each page preloads only the Latin file of its body font; other subsets (Cyrillic, Greek, Vietnamese and more) download only when a page uses those characters. The fonts are open-licensed (SIL OFL 1.1) and come from Fontsource; this adds about 1.4 MB to the npm package. A custom theme whose fonts are not bundled still loads them from Google Fonts.

- **Presentational components rendered at build time.** Callouts, alerts, badges, cards, tiles, columns, frames, panels, asides, steps and indents are now rendered into each page's HTML when the site is built (as Declarative Shadow DOM), so they show their final look before any JavaScript runs, and pages that use only these components download no component code or Lit at all: the app script is the only JavaScript they load (15.6 KB gzipped). If client-side navigation then reaches a page with an interactive component, the app loads the component core on the spot. Interactive components (tabs, code blocks, search and the like) still load in the browser as before. Nothing changes for hosting: the output is still static files. Set `"build": { "prerender": false }` in `docslit.json` to render every component in the browser instead. Offline builds are not affected.

- **Smaller app script.** Search, the sidebar filter and WebMCP now load from their own small files the first time a visitor uses them (opening search, focusing the filter, or a browser that supports WebMCP on a site that enabled it). The app script every page loads drops from 19.5 KB to 15.6 KB (minified and gzipped). Hovering or focusing the search button still fetches search in the background, so it opens without a wait. The plain-named `docslit-app.js` keeps everything in one file for anything that links it directly.

- **Pages parse in parallel on larger sites.** Sites with 50 or more pages, built on a machine with 4 or more cores, now parse their Markdown in worker threads. Clean builds got up to 14% faster on 4 cores (Vue.js docs 6.2 s to 5.4 s, Material for MkDocs 7.0 s to 6.0 s; the Prettier docs, which spend most of their time highlighting code, about 2%). Output is unchanged. Smaller sites and 2-core machines (where this measured no gain) parse on the main thread as before. Set `DOCSLIT_PARSE_WORKERS` to a number of workers to override, or to `0` to turn it off.

### Bug fixes

- **Code blocks inside lists are always highlighted.** A fenced code block indented under a list item (or a `~~~` fence) did not load its language's grammar, so it was coloured only if another page that loaded the same grammar happened to be parsed first. On the Vue.js docs, 18 pages had uncoloured blocks.

- **Invalid frontmatter no longer crashes the CLI.** A page whose frontmatter is not valid YAML, most often a value with an unquoted `: ` such as `description: Notes for 0.3: agent skills`, made `docslit validate` and `docslit build` exit with a stack trace, and `docslit lint` passed the page. All three now report a `frontmatter-invalid` error with the file, the line and a fix (`Quote the value: description: "Notes for 0.3: agent skills"`). Validate goes on to check the rest of the site; build stops with that message.

- **Autogenerated sidebars on version branches.** A version branch whose sidebar uses `autogenerate` or `"auto"` now gets its generated sidebar instead of an empty one.

---

## 0.3.0 (2026-12-02)

### Security

- **Imports stay inside the source project.** Image, logo, favicon, code and snippet references that resolve outside the source tree or asset root, including through symlinks, are no longer copied into the imported site. Mintlify compatibility mode also refuses a cache path that passes through a symlink or resolves outside the project.

### What's new

- **Use Mintlify projects without a permanent import.** In a folder with `docs.json` or `mint.json` and no `docslit.json`, `docslit dev` and `docslit build` convert the project into a local cache and run it from there; build output still goes to the project's `dist/`. Dev watches the source and reconverts on changes, keeping the last good version if conversion fails. Use `--no-compat` to disable this mode, or `docslit import` for a permanent conversion.
- **Start with just Markdown.** A `docs/` folder works without `docslit.json`: the sidebar is generated automatically and the site name comes from the folder. Page titles fall back to the first H1, then the filename.
- **Accessibility checks.** `docslit check a11y` runs axe-core in Playwright's Chromium against a built site, including component shadow DOM, in light and dark themes. Choose WCAG level, pages, theme, output format (`text`, `json` or `github`) and failure severity with command options. Playwright and axe-core are optional peer dependencies.
- **Agent-specific pages and skills.** `docs/<id>.agent.md` replaces the page body in Markdown copies and `llms-full.txt` while leaving HTML and search unchanged. Publish `skills/<name>/SKILL.md` under `/.well-known/agent-skills/`, with discovery links and digests; `agents.skills: false` opts out. Validation reports orphaned agent pages and invalid skills.
- **More agent discovery controls.** Optional `agents.contentSignals` adds content signals to robots and response headers; `agents.markdownFrontmatter` adds metadata to Markdown copies. Builds also generate `sitemap.md` and `changes.md`, advertise Markdown and `llms.txt` through discovery links, and mark Markdown copies `noindex`. Agent URLs now include `basePath`.
- **Agent indexes for large sites.** `agents.llms` controls the size of `llms.txt` and `llms-full.txt`: large indexes split into section sub-indexes, and full text truncates at a page boundary with a warning. Sites with tabs also get tab-specific indexes; `docslit mcp` follows the sub-indexes.
- **More ways to use docs with agents.** The MCP reader and generated server add code-example and navigation tools plus documentation prompts; the reader also exposes `docs://page/` resources. Experimental `agents.webmcp` registers browser search and page tools when enabled. The page action menu can offer Claude Code, Codex, Cursor and VS Code MCP links.
- **Redirect patterns.** Redirects support named parameters and wildcards, as well as temporary redirects with `permanent: false`; Mintlify and Fern imports retain wildcard redirects. Validation reports invalid rules and missing targets.
- **Changelog filters and feeds.** Entries get stable anchors, tagged changelogs get an automatic filter when they have at least two tags, and each changelog page gets an RSS feed with one item per entry.
- **Branding and SEO.** Logo and favicon files are detected automatically; a site-name monogram is generated when no favicon is available. `seo.titleTemplate` and `seo.organization` add title and publisher controls, translated pages get appropriate hreflang links, and `issueUrl` adds a prefilled "Report an issue" link. The first content image loads eagerly unless its loading behavior is specified.
- **Analytics and styling.** Analytics presets now include Clarity, Hotjar, Segment, Mixpanel and Amplitude. Custom CSS can use Mintlify-style layout and component hooks, with `::part()` support for component internals; `cssHooks: false` disables hook translation. Static pages expose `html[data-current-path]`, updated on navigation.
- **Faster pages for visitors.** Lighthouse performance on imported sites is now 95–100, with total blocking time (the metric that held scores down) at 0–40 ms instead of about 500 ms on Material for MkDocs pages:
  - Pages load a small core module (`docslit-core.js`, about 5 KB gzipped). It imports only the component families the page uses (`docslit-c-<family>.js`, preloaded with `<link rel="modulepreload">`), including for content added by client-side navigation. Per-page component JavaScript drops from 43 KB to about 5–25 KB gzipped. `docslit.js` is still written with every component, for anything that loads it directly.
  - Block components (code blocks, callouts, tabs, accordions, steps, cards, fields and more) render when they come within one screen of the viewport. Until then they show their pre-upgrade layout, which now applies while they wait as well. Deep links, table-of-contents jumps and printing render what they need first.
  - The search index is built when a reader heads for search (hover, focus or tap on the search box, or the shortcut), in slices that yield to the page, instead of on every page load.
  - Fewer layout shifts: the announcement bar is measured before the first paint, tables are wrapped in their scroll container at build time (bare tables widened pages on phones), tiles reserve their height before they render, and the Google Fonts stylesheet no longer blocks rendering.

### Bug fixes

- Translated sites now have their own search index and agent indexes, and locale landing pages consistently follow sidebar order.
- `docslit deploy --vercel` writes agent discovery headers to the project-root `vercel.json`, where Vercel can use them.
- Improved component contrast, tree and table semantics, and API playground labels. Accessibility checks render deferred components and freeze shadow DOM transitions before measuring.
- A page named `index` no longer gets replaced by a redirect to itself. Changelog filters have proper spacing, and nonnumeric version labels no longer get a `v` prefix.

## 0.2.2 (2026-11-24)

### Security

- Inline Markdown in component attributes (`wc-endpoint` and `wc-field` descriptions, `wc-frame` hints) no longer allows script links or attribute injection: link targets other than relative URLs, `#fragments`, `http(s):` and `mailto:` (for example `javascript:`) are rendered as plain text, and quotes are escaped. Descriptions taken from third-party OpenAPI specs could previously run script on the docs site.

### What's new

- **Lit ships with your site.** Published (non-offline) sites no longer load Lit from `esm.sh`: `docslit build` copies the bundled Lit into `docslit-vendor/` next to `docslit.js` and the import map points there, so sites run the exact Lit version DocsLit was tested with and render components without a third-party CDN. The vendored bundles also share one copy of Lit core (the `unsafeHTML` bundle used to embed its own lit-html), and the lazily loaded Mermaid is pinned to 10.9.8 instead of the floating `mermaid@10`.
- **Import Docusaurus, VitePress and Starlight content.** `docslit import` (or `--from docusaurus|vitepress|starlight`) reads the content folders from `docusaurus.config` (docs and blog paths, also under `website/`), VitePress `srcDir` and Starlight `src/content/docs`, skipping versioned copies, translations and `_partials`. `:::type[Title]` / `::: type Title` containers, `::: details` and VitePress `::: code-group` become DocsLit components; `TabItem`, `Admonition`, typed `Aside`, `LinkCard`, `CardGrid`, `LinkButton`, `Fragment` and `ClientOnly` / `BrowserOnly` are mapped; Vue-only syntax (`<script setup>`, `<style>`, `[[toc]]`, `{{ }}`, `:prop` / `@event` / `v-*` attributes) is removed or escaped so pages parse; `.html` links and Docusaurus `/blog/YYYY/MM/DD/name` URLs resolve to the imported pages.
- **Faster builds with many code blocks.** The Shiki highlight cache is written once when the build goes idle instead of every 20 new entries, which rewrote the whole file each time. A clean build of the Vue.js docs (about 1,000 code blocks) went from 12.3 s to 6.9 s.
- **Code highlighted on all cores.** Before pages are parsed, `docslit build` finds the fenced code blocks that are not in the highlight cache and highlights them in worker threads, one language per worker where possible (Shiki compiles each grammar per thread, so this avoids paying that compile on every core). The page parse then reads the results from the cache, so the output is byte-for-byte the same; anything the scan misses is highlighted as before. Small sites skip it, since starting workers would cost more than it saves. Clean builds on 4 cores: Prettier's docs and blog (about 1,700 code blocks) 10.0 s → 6.1 s, the Vue.js docs 7.0 s → 5.8 s, the Starlight docs 2.9 s → 2.3 s. `DOCSLIT_HIGHLIGHT_WORKERS=0` turns it off and a number sets the worker count. `--profile` shows it as the `highlight` phase.

## 0.2.1 (2026-11-24)

### Breaking / behaviour changes

- **Node.js 22.22.0 or later is required**; the optional Playwright peer requires 1.65.1 or later. Dependencies were updated to their latest releases.
- **Open Graph images are opt-in.** `docslit build` no longer renders a PNG per page unless you ask for it with `--og-images`, `"ogImage": true` or `"build": { "ogImages": true }` in docslit.json (`--no-og-images` still turns them off). They were the slowest and largest build output; pages keep their `og:title` / `og:description` tags either way. `docslit import` enables them for MkDocs sites that used Material's social cards.

### What's new

- **Python API reference (mkdocstrings replacement).** Document a Python package without running Python at build time. `docslit api python <package>` (`--docstyle`, `--search`, `--from`, `--pages`, `--json`) creates the Griffe JSON dump `api/python/<package>.json` with `griffe`, `uvx griffe` or `python -m griffe`, records the package in the new `python` setting of docslit.json (`packages`, `docstringStyle`, `options`) and with `--pages` scaffolds one `::: module` page per public module plus an "API reference" sidebar group. Pages use mkdocstrings-style `::: pkg.Obj` directives with mkdocstrings-python options and render signatures, parameter tables, examples and callouts as plain Markdown; `[text][pkg.Obj]` and `[pkg.Obj][]` autorefs resolve across pages, the build writes a Sphinx `objects.inv` for intersphinx, and `docslit validate` reports the same Python API reference issues as the build (`api-data-missing`, `api-ref-unresolved` and `api-render` as warnings, `api-object-missing` as an error) with file-relative line numbers. `docslit import` keeps mkdocstrings directives (options normalised, `selection:` / `rendering:` merged, unsupported keys reported once), writes `python` to docslit.json and adds a single `mkdocs-python-api` item to `MIGRATION.md` with the `docslit api python <pkg> --search <paths>` command.
- **Code annotations.** Add the `annotate` flag to a fence (```` ```python annotate ````) and end a comment with `(1)`, `(2)`, … (`(1)!` hides the comment characters). The ordered list right after the block holds the notes: each marker becomes a numbered badge that opens its note in a popover (without JavaScript the list stays visible under the code). `docslit import` converts MkDocs Material code annotations (`{ .annotate }` or the `content.code.annotate` feature) to this syntax.
- **Faster, leaner builds.** `--incremental` (or `"build": { "cache": true }`) reuses unchanged pages and assets; `--no-search-index`, `--no-llms-txt`, `--no-mcp` and `--no-sitemap` skip individual generators; `--profile` prints per-phase timings and `docslit cache clean` clears the build cache. OG images render in a worker pool, are cached, and are written as lossless RGB PNGs about 5x smaller than before. Pages are parsed with bounded concurrency, so very large sites (750+ pages with big changelogs) no longer run out of memory, and sidebar group `root` pages are always built.
- **Faster `docslit validate`.** Each page is parsed once and shared across checks, and very large pages are parsed per heading section: about 4x faster on large sites with identical results.
- **MkDocs importer: Jinja includes, announcement banner, footnotes.** Block `{% include "x.md" %}` (mkdocs-macros, honouring `include_dir`) and `{% include-markdown "x.md" start=… end=… heading-offset=… dedent=… rewrite-relative-urls=… %}` lines are inlined recursively (depth 5) when the file is Markdown and found; non-Markdown partials, missing files, cycles and inline Jinja stay as written and are reported with file:line. The `{% block announce %}` of a Material `custom_dir/main.html` becomes the `announcement` setting (text and links kept). Footnotes are covered by an end-to-end build test.
- **Better icon conversion in the MkDocs importer.** Material Design Icons, Octicons and Simple Icons shortcodes (and front matter `icon:`) are mapped to the closest bundled Lucide or Font Awesome icon (explicit table plus suffix, size and brand-prefix rules; for example `material-information-outline` becomes `info`, `octicons-mark-github` becomes `github`, `simple-stackoverflow` becomes the Font Awesome brand). Icons with no faithful match are still removed and listed in `MIGRATION.md`.

### Bug fixes

- Anchor links (`#section`) now scroll to their target when a page is opened from a link or the hash changes (the fragment was dropped on load).

## 0.2.0

### Breaking / behaviour changes

- **`docslit build` no longer writes `functions/` into your project.** The build writes only into the output folder (`dist/` or `--out`). It still refreshes an existing `functions/_middleware.js` that carries the "generated by DocsLit" marker. Run `docslit deploy --cloudflare` after a build to install the Markdown-negotiation middleware for Cloudflare Pages.
- **`docslit login` now needs your account password or a dashboard token.** It prompts for email and a hidden password, or takes `--token <token>`. It no longer creates accounts: sign up on the website and verify your email first. `--name` is ignored with a note. Interactive login needs a terminal.
- **New cloud auth sources:** `DOCSLIT_TOKEN` (takes priority over the stored login) and `DOCSLIT_API_URL` for CI and non-interactive use. The API URL must use https except for localhost.
- **`docslit logout`** removes the stored config and revokes the token on the server.
- **`docslit rollback <slug> [deploy-id]`** restores a specific deploy (it lists deploys when you omit the id) and asks for confirmation unless `--yes`. `publish` gained `--project`, `--out` and `--build`.
- **DocsLit Cloud enforces publish and plan limits:** zip size, file count and per-file and extracted size caps; project, monthly deploy and rollback limits per plan; reserved project slugs. Hosting files such as `_middleware.js`, `functions/`, `vercel.json`, `_headers`, `_redirects` and `mcp-server.js` are not served.
- **`docslit import` was rewritten on a real MDX parser.** Output differs from earlier 0.2.0 previews and 0.1.x: callouts get no forced title (`<Note>` is `<wc-callout type="note">`, `<Danger>` is `type="danger"`, `<Check>` is `type="check"`), steps are not numbered (`n` is written only for `stepNumber`), Mintlify `Tabs` get `sync="mintlify"`, `Panel` becomes `wc-aside`, `Frame` gets `border`, `Card` `color` becomes `icon-color` and `icon` is no longer renamed to `icon-name`, `Badge` `color` becomes `variant`, `Update` keeps `label`/`description`/`tags`, `Tooltip` and `Icon` are converted instead of removed, `ParamField` keeps its location as `in`, Mintlify page `tag` becomes `badge`, and `sidebarTitle` becomes `sidebar_title`. The Mintlify-style tag bridge that reads PascalCase tags inside Markdown pages follows the same rules, and its Font Awesome to Lucide rewrite table (`FA_TO_LUCIDE`) is gone because icons now resolve at build time.
- **Hidden pages are built.** A page with `hidden: true` in its frontmatter is built and reachable even when no sidebar lists it, and stays out of the sidebar, search, `llms.txt` and the sitemap (with `noindex`). Frontmatter `tag` still means the page-header category; the sidebar badge is `badge`.
- **Sidebar links are absolute** (`/guides/install`), so they resolve from any page depth.
- **`wc-icon` and every `icon` attribute resolve at build time** to inline SVG from bundled Lucide and Font Awesome Free. The Font Awesome CDN fallback is gone: icons never fetch anything at view time and work from `file://`. An unknown icon name renders nothing and `docslit validate` warns (`unknown-icon`, with a suggestion). With `icons.library` unset (`auto`), the original 33 built-in names keep the Lucide look.
- **`docslit theme list` output changed** to list themes, palettes and custom variables (`--json` added). `docslit theme init` is unchanged.
- **`docslit validate`** issues now carry a stable `code` and a `fix`, and line numbers count from the first line of the file including frontmatter. Links to existing files (images, PDFs, downloads) and query-only links (`?q=…`) are no longer reported as broken page links.

### What's new

- **Prebuilt themes.** `"theme": "peppermint"` (airy SaaS look, familiar to Mintlify users), `"frond"` (crisp technical, familiar to Fern users), `"tonal"` (Material 3 style, accents and surfaces derived from one seed colour), `"folio"` (book / knowledge base) and `"ledger"` (API reference), plus the unchanged `"default"`. A theme is the look (layout, type, shape); a palette is the colour set, so any theme works with any palette and brand colours: `{ "theme": { "name": "tonal", "palette": "ocean", "appearance": "light" } }`. Existing configs (`"theme": "ocean"`, theme objects, theme files) render exactly as before. New palettes: mint, ink, paper, steel, iris. New commands: `docslit theme list [--json]`, `theme use <theme> [--palette <p>]`, `theme tokens [--json]`, `init --theme`, and `docslit dev --theme-picker` to try every combination live. Themed sites meet WCAG AA contrast for every derived colour; `validate` suggests the nearest name for typos and warns about low-contrast custom colours.
- **Switch from Mintlify or Fern in one command.** `docslit import <dir>` converts every Mintlify (`docs.json` or `mint.json`), Fern (`docs.yml`) and GitBook (`SUMMARY.md`) page, component, code block, snippet, link and asset, maps navigation (tabs, groups, anchors, dropdowns, products, versions), branding (logo, favicon, colours, fonts), navbar, footer, banner, redirects, contextual menu, analytics (ga4, posthog, plausible, fathom; gtm as a `head` script), SEO meta tags and OpenAPI, selects a matching theme (`peppermint` for Mintlify, `frond` for Fern, `folio` for GitBook) with the source brand colours on top, validates the result and writes `MIGRATION.md` (or the `--json` report) listing every item that needs a human with `file:line`, what was done instead and how to fix it. Unknown or custom components stay in the page inside a marked "Unconverted component" callout. New flags: `--from`, `--theme`, `--no-theme`, `--versions tabs|latest`, `--force`, `--json` (plus the existing `--out` and `--dry-run`). Known limits, each reported with a fix: versions become tabs, only the first language is converted, wildcard redirects are skipped, custom JavaScript and React components and Fern API snippet components are not converted, and content gated by login or roles is removed.
- **Switch from MkDocs, Material for MkDocs or Zensical in one command.** `docslit import <dir>` reads `mkdocs.yml` (including `INHERIT`, `!ENV` and Python YAML tags) or `zensical.toml` and maps `docs_dir`, `nav` (sections, index pages with `navigation.indexes`, top-level `tabs` with `navigation.tabs`, external links), site name, URL and base path, repo link, copyright, social links, Google Analytics, palette colour, scheme and fonts, logo, favicon, `extra_css`, `extra_javascript`, `exclude_docs`, the `redirects` plugin and `extra` values used by macros. Pages are converted as plain Markdown (no MDX parse): `!!!` / `???` / `???+` admonitions, `///` blocks (admonitions, `details`, `tab`, `caption`, `html`, `define` and custom types), `===` content tabs (synced with `content.tabs.link`), `--8<--` snippets (lines and sections; a fence holding one snippet becomes a `file=` import), FastAPI-style `{* file hl[…] *}` includes, fence `title` / `hl_lines` / `linenums` and Mermaid, heading `{ #id }`, `{ .md-button }`, image `{ width= }`, `++keys++`, `==mark==`, `^^ins^^`, `^sup^`, `~sub~`, abbreviations, definition lists, `markdown` HTML blocks (Material grid cards, as a list or `{ .card }` blocks, become `wc-tiles` of `wc-card`; other grids keep compat CSS), `\( \)` math and Material / Font Awesome / Octicons / Simple icons. Links follow MkDocs rules (`.md` links relative to the file, other links relative to the page URL). Blog plugin posts keep their `date` (and `date.updated`), get `layout: post`, and are listed newest first on the blog index with author names (from `.authors.yml`) and excerpts; category and archive pages are generated, and the dated Material URLs redirect to the new pages. Pages outside `nav` are listed in a hidden group, so every page is built. `MIGRATION.md` lists every plugin, extension, theme override, Jinja expression that was not carried over, and repeated items are grouped with all their locations. Configs with other names are found too (`mkdocs-online.yml` with `INHERIT`, `docs/mkdocs.yml`), and `--config <file>` points at any MkDocs config.
- **Component parity with Mintlify and Fern.** New components: `wc-embed` (responsive video and iframes with a privacy-friendly YouTube, Vimeo and Loom facade), `wc-github-repo`, `wc-walkthrough` (with `wc-walkthrough-step` and `wc-walkthrough-substep`), `wc-colors` with `wc-color-row`, and `wc-if` (build-time conditions by `version`, `locale`, `attr`/`equals`/`not-equals`, `not` and audience `for="humans|agents"`; excluded content never reaches the HTML, search index or generated Markdown). New attributes: callouts (`danger`, `check`, `launch`, `icon`, `icon-type`, `color`), banner (`critical`, `color`, `dark-color`, `icon`), badge (`size`, `shape`, `icon`, `outlined`, `minimal`, `disabled` and more variants), tooltip (`tip`, `headline`, `cta`, `href`, `position`), update (`label`, `description`, `tags`), frame (`hint`, `border`, `background`), accordion and expandable (`description`, `icon`, `open`), aside (`title`, `sticky`), steps (`title-size`, `icon`, `no-anchor`), tabs (`default-tab`, `border-bottom`, `icon`), `wc-view`, files (`collapsed`, `openable`, `href`, `comment`), cards (`icon-color`, `icon-size`, `icon-position`, `horizontal`, `img`, `img-position`, `cta`, `arrow`, `type`), tiles with image previews, buttons (`outlined`, `minimal`, `full`, `rounded`, `mono`, `active`, `disabled`, `icon`, `right-icon`, more variants), prompt (`description`, `actions`, `single-line`, `hide-prompt`), `wc-table` (`sticky`, `searchable`, `placeholder`, `max-height`), `wc-field` (`pre`, `post`, `placeholder`), `wc-download` (`sources` as a ZIP, `size`), `wc-copy` (`clipboard`), `wc-image` and `wc-include` props that fill `{{name}}` placeholders in snippets.
- **Build-time icons.** Lucide and Font Awesome Free names, Font Awesome classes (`fa-solid fa-gear`, `fa-brands fa-github`), `lucide:name`, emoji, image paths and inline SVG work in `wc-icon` and every `icon` attribute, sidebar, tabs, anchors, navbar and contextual menu. `icons.library` (`auto`, `fontawesome`, `lucide`) chooses which library wins for bare names.
- **Code block features.** Highlighted, focused and diffed lines (`{1,3-5}`, `highlight=`, `focus=`, `[!code ++]` and friends), line numbers with `startLine`, `maxLines` and `expandable` collapsing, `wrap`, `nocopy`, header icons, `file=` imports with the same options, and `wc-code-group` with `dropdown` and sync by language or `for=` token across groups and tabs. Mintlify and Fern fence options work unchanged.
- **Navigation parity.** Top-level `tabs` (header or sidebar placement, link tabs, `landing`, `path`, `hidden`, per-tab `anchors`), global `anchors`, sidebar icons, badges, `availability`, `deprecated`, `hidden`, external link entries, groups with a linked `root`, `expanded` and `open-by-default`, navbar link types (`github` with a client-side star count, `discord`, `dropdown`, `filled`, `outlined`) and `navbar.primary`, light and dark logos with `href`, `text` and `height`, footer `columns` and `socials`, site `layout` settings (widths, `tocDepth`, `contentAlignment`, `tabsPlacement`, `tabsStyle`, `tabsAlign`, `showDescription`, `hideNav`, `hideFeedback`), seven page layouts (`guide`, `overview`, `wide`, `center`, `frame`, `full`, `api`) with frontmatter `hide_toc`, `toc_depth`, `hide_nav`, `hide_feedback`, `hide_actions`, `subtitle`, `eyebrow`, `headline`, `badge`, `availability`, `deprecated`, `hidden`, `noindex`, `searchable`, `tab` and `contextual`, and a configurable contextual "Copy page" menu (`copy`, `view-markdown`, `chatgpt`, `claude`, `perplexity`, `mcp` and custom links with `{url}`, `{markdown_url}`, `{title}` and `{path}` placeholders).
- **Agent-driven migration.** The MCP tool `convert_mdx` converts one Mintlify, Fern or GitBook page or snippet without writing anything and returns the Markdown, the issues to fix and the components converted. `get_project_info` reports the current theme and the available themes and palettes. `docslit agents print migrate` prints the migration skill, which now starts with `docslit import`.
- **`docslit validate`** checks theme names, appearance, radius and colour contrast, navigation (tabs, anchors, navbar, layout, logo, contextual options, page `layout`, `toc_depth`, `tab`) and unknown icons, each with a stable code and a `fix`.

- **Visual QA pass.** New `scripts/qa-visual.js` (Playwright, not part of `npm test`) sweeps any built site at 1440 / 1100 / 820 / 390 in light and dark: console and network errors, overflow, text contrast, focus visibility, drawer / search / dropdown states, screenshots and contact sheets. Fixes found with it: root group links in the sidebar no longer indent, wide wordmark logos shrink instead of sliding under the header controls on phones, the locale switcher matches the version dropdown in themed sites, an explicit `layout.tabsStyle` now wins over a theme's tab styling (peppermint), `wc-badge` icons no longer render as a pill inside the pill, `wc-callout icon="none"` collapses the icon column, step connector lines reach the next step, `wc-update` headings align with their date, `wc-image` / `wc-responses` / `wc-api-examples` / `wc-playground` keep their spacing, light-mode contrast of callout titles, required / status / method badges, code tokens and beta badges, `wc-mermaid` follows light and dark and shows its source when the CDN is unreachable, the dev server renders the `noindex` robots meta, and `docslit validate` resolves links to `<dir>/index` pages (the importer now keeps `index` pages instead of renaming them to `overview`). The classic theme's secondary text colour (`--text3`) was lifted to AA contrast.

#### AI agent tooling

- **`docslit mcp`**: a Model Context Protocol server over stdio. In a project (authoring mode) it offers 14 tools (`get_project_info`, `list_pages`, `read_page`, `search_docs`, `list_components`, `get_component`, `get_authoring_guide`, `get_schema`, `create_page`, `update_page`, `validate`, `check_markup`, `convert_mdx`, `preview_page`), resources and prompts. With a site URL (reader mode) it offers `get_docs_overview`, `list_pages`, `get_page` and `search_docs` for any published DocsLit site. `--print-config [claude|cursor|vscode] [url]` prints client config.
- **`docslit agents init|print`**: writes `AGENTS.md`, Claude Code skills, Cursor, Copilot, Windsurf and Gemini files and merges MCP config, without overwriting your edits. `docslit init` also writes `AGENTS.md` (`--no-agents` to skip).
- **`docslit components [tag] [--json]`**, **`docslit schema [config|frontmatter]`** and a `$schema` key in new `docslit.json` files. The skills are generated from the same component manifest.
- **`docslit validate --format json`** prints `{ ok, summary, issues[] }`.
- **`docslit lint`**: 16 quality rules (descriptions, headings, code languages, alt text, link text, page length and more), `lint.rules` config, `--format pretty|json|github`, `--strict`, and `<!-- docslit-lint-disable -->` comments.
- **`docslit new`** gained `--description`, `--position` and `--json`, and never prompts.
- **Hosted MCP on DocsLit Cloud:** every published site serves `/mcp` and `/.well-known/mcp.json`, plus `Accept: text/markdown` negotiation.

#### Authoring

- **Autogenerated sidebars:** `"sidebar": "auto"` or `"autogenerate"` on a group, ordered with `sidebar_position`, hidden with `sidebar: false`, labeled with `_category.json`.
- **Collapsible sidebar groups** with `collapsed`; the reader's choice is remembered.
- **Code import from source files** with fence meta `file=`, `lines=` and `region=`.
- **Math** with KaTeX at build time: `$$...$$`, `math` fences, `math.singleDollar` and `"math": false`.

#### Reader

- **Synced tabs:** `sync="key"` on `wc-tabs` and `wc-code-group`.
- **Page feedback widget:** `feedback` config and frontmatter, JSON POST to your endpoint, analytics events and a `docslit:feedback` browser event.
- Heading copy-link icons, `kbd` and `details` styling.

### Bug fixes

- **Search:** the vendored FlexSearch bundle keeps its default export, and `--offline` builds ship a classic-script copy, so search works again, including from `file://`.
- **Generated `mcp-server.js`** uses newline-delimited JSON-RPC (the standard MCP stdio framing) and negotiates protocol versions.
- **`logo`, `favicon` and `css`** files are copied to the same relative path the HTML references.

### Fixed

- **Multi-line code blocks rendered double-spaced** in Chromium (`.line{display:block}` plus the newline between Shiki's line spans). Lines are now inline spans separated by the newlines, so a block is `lines x line-height` tall in `wc-code-block` and `wc-code-group`, light and dark, online and offline. Copy output is unchanged, line numbers stay aligned and no longer count a phantom last line. Fenced `filename="..."` and `linenumbers="true"` were silently dropped; they now reach the component.
- **`check_markup`, `create_page` and `update_page`** reported false `unexpected-closing-tag` errors for any multi-line fenced code block that contained `wc-*` tags. Fences (``` and ~~~, longer fences, indented fences, unterminated fences) are now masked whole. `wc-field` directly inside `wc-schema` and the compile-time `<wc-var name value />` are no longer flagged, and a project's custom components are recognised however the file is named.
- **`sync` on `wc-tabs` and `wc-code-group`** was missing from the component manifest (and so from `components --json`, `check_markup` and the generated skill). The manifest test now also scans `getAttribute`/`hasAttribute` reads, not just Lit `static properties`.
- **Generated `mcp-server.js` on versioned builds** looked for the Markdown files and `search-index.json` next to itself instead of in `<version>/`. It is now version-aware: an optional `version` tool argument, defaulting to the build's default version, and pages shared with the default version resolve. It also accepts protocol version 2025-11-25, like `docslit mcp` and the hosted MCP endpoint.
- **`sidebar_title`** is now used as the sidebar label (explicit and autogenerated sidebars, dev, static, offline, versioned and locale builds). The page title and H1 are unchanged.
- **`docslit new --position <n>`** now also inserts the page at that position in an explicit sidebar group. `--group` and the MCP `create_page` group inference now find nested sub-groups, and a page already listed anywhere in the sidebar is not added twice.
- **`docslit validate`** now checks component attributes, enum values, required attributes, nesting and unclosed tags (stable codes, whole-file line numbers, `fix` text; unknown attribute and invalid value are warnings, unclosed tags are errors); duplicated `missing-asset` issues for Markdown images are gone and bare relative image paths are checked; code-import failures have their own codes (`code-import-missing-file`, `-missing-region`, `-invalid-lines`, `-outside-project`, ...) with a `fix`; `{{VAR}}` backed by a runtime `<wc-var default>` is no longer `var-undefined` (the build no longer warns either); `--format github` prints only annotations; unknown `--format` values and unknown options exit 1 with a message.
- **Invalid TeX** now produces a `math-invalid` validate warning (KaTeX message and line) and a build-time warning line instead of silently rendering a `katex-error` span.
- **`docslit lint --fix`** was accepted and did nothing; it is now an unknown-option error.
- **`docslit deploy`** hard-coded `dist/`; `--out <dir>` is now honoured by the GitHub Pages, Netlify and Cloudflare recipes, the middleware lookup and the printed one-liners.
- **`docslit --help`** listed only some flags. It now documents every command and flag, `docslit <command> --help` and `docslit help <command>` work, a test keeps the help in sync with the code, and unknown commands suggest the nearest command.
- **`wc-icon`** documented Font Awesome class strings (`fa-brands fa-github`) but fetched by bare name only. Class strings (`fa-solid`/`fas`, `fa-regular`/`far`, `fa-brands`/`fab`) are now understood, and the manifest describes the built-in set and the CDN fallback accurately.
- **Offline and versioned builds** no longer copy an unused `flexsearch.js` to the output root.

#### Search engine fixes (404s and canonical warnings in Google Search Console)

- **Every link the build generates now resolves from any page depth.** Sidebar items, OpenAPI sidebar items, the Docs/API Reference mode links in the sidebar and navbar, and tab links use absolute paths that include `basePath`, the locale and the version (`/docs/fr/1.0/get-started/sign-in`). Before, some of them used the bare page id, which crawlers resolve against the current folder, so `/reference/limits` linked to `/reference/get-started/sign-in` and every page produced a 404 for every other page.
- **The site root no longer duplicates the first page.** `index.html` (and each `<version>/index.html` and `<locale>/index.html`) is now a redirect to the first page with a canonical link to it. The old copy kept the first page's canonical while the sitemap listed `/`, and its relative content links pointed one folder too high. The sitemap no longer lists `/` or `/<version>/`; every URL in it is the canonical URL of a page.
- **`robots.txt` no longer lists `llms.txt` as a sitemap.** `llms.txt` stays at its well-known path.
- **`basePath` is applied everywhere.** `sitemap.xml` URLs, the `Sitemap:` lines in `robots.txt`, the versioned root redirect, the version switcher and version-rewritten content links now include `basePath`, so they match each page's canonical URL.
- **Locale sites link only to pages that exist.** Pages without a translation are built into the locale folder from the default-locale source, with a canonical link to the default-locale page, instead of being linked to and missing.
- **Offline builds** use `#page-id` links for the sidebar, previous/next buttons and mode links, and `index.html` for the logo, so they work from `file://` and when opened in a new tab.
- **Markdown content negotiation works on Vercel.** New `docslit deploy --vercel` writes `vercel.json` (unless you have one) and a project-root `middleware.js` that returns a page's Markdown when the `Accept` header prefers `text/markdown`. The rewrite DocsLit put in `dist/vercel.json` never ran: Vercel reads `vercel.json` only from the project root, and it applies rewrites only after the static `.html` file has already matched. `dist/vercel.json` now sets `cleanUrls` and the `.md` content type instead.
- **`Accept` headers are parsed with q-values.** `text/markdown, text/html;q=0.9` and `text/markdown, text/html` now get Markdown; before, any mention of `text/html` returned HTML. Browsers still get HTML.
- **`llms.txt`** no longer contains a literal `https://…/{slug}.md` line, which link checkers and AI-readiness scanners reported as a broken link.
- **`scripts/crawl-dist.js`** crawls a built site the way a search engine does and reports every link whose target is missing: `node scripts/crawl-dist.js dist [--base /docs] [--file]`.

---

## 0.1.11

### Breaking / licensing

- **Relicensed to Apache-2.0** — the CLI is no longer AGPL-3.0. DocsLit Cloud remains proprietary.
- **Node engines lowered to `>=20.19.0`** — aligns with common CI images and `@redocly/openapi-core`.
- **FlexSearch vendored** — search no longer loads from `esm.sh` at runtime.

### What's new

- Site customization: `navbar`, `footer`, `head`, `css`, `analytics`, `favicon` in `docslit.json`
- `basePath` for GitHub Pages and subpath deploys
- Site-level `redirects` plus frontmatter `redirect` stubs (`_redirects`, `vercel.json`)
- Interactive API playground (`wc-playground`)
- Changelog/blog layouts with RSS/Atom feeds
- Image lazy-load, lightbox, dark variants, CLS width/height
- Build-time OG/Twitter card images
- Section-level search with build-time heading IDs
- Sitemap `lastmod` from git history
- i18n via `docs.fr/`-style locale directories
- `docslit new`, `docslit deploy` recipes, `validate --external` / `--format github`
- `docslit.config.js` hooks (`transformPage`, `onBuildEnd`)
- Persistent Shiki highlight cache across runs

---

## 0.1.8

### What's new

#### Offline mode overhaul

**Multi-file offline builds with lazy page loading** — offline mode now breaks the monolithic single-HTML output into per-page JS files that self-register on a global and load on demand via script injection. This works from `file://` URLs without a server. Vendor JS is inlined as data URIs to avoid CORS restrictions. Hash-based navigation is used on `file://` with History API fallback. Delegated click handlers support inline content links and web component hrefs (`wc-tile`, `wc-card`, `wc-button`). SEO-only artifacts (`llms.txt`, `.md` files, sitemap) are skipped in offline mode.

**Offline security hardening** — removed DOM-based XSS vectors in `_show404` and `_buildPrevNext` by escaping interpolated values. All inline event handlers are stripped from offline HTML markup and replaced with centralized event delegation. Google Fonts requests are removed for air-gapped compatibility. Fixed versioned offline builds that were writing null shared files to disk.

#### Authoring preprocessor (MVP)

**Compile-time reusable content includes** — added `<wc-include src="..."/>` support with a strict, opinionated policy:
- include targets must resolve under `docs/_reusables/**`
- only `.md` files are allowed
- include tags must be self-closing
- path traversal and symlink escapes are blocked

**Page and global variable precedence** — added compile-time variable expansion with deterministic precedence:
1. global `attributes` from `docslit.json`
2. page frontmatter `attributes`
3. page-local declarations via `<wc-var name="X" value="Y" />`

`{{VAR}}` placeholders in prose now resolve using this precedence chain.

**AsciiDoc-style pass-through escape** — added `pass:[...]` for literal rendering of syntax that should not be processed. Useful for documentation examples like `pass:[{{TOKEN}}]` and `pass:[<wc-include src="..." />]`.

#### LLM and markdown delivery

**Expanded markdown output for AI consumers** — build output `.md` files are now written from preprocessed content (includes and compile-time variables resolved), instead of copying raw source files.

**Expanded markdown in dev/content negotiation** — markdown responses from `.md` routes and `Accept: text/markdown` now return preprocessed markdown, including version-aware branch resolution in versioned docs mode.

**LLM artifacts use expanded content** — `llms-full.txt` and `search-index.json` now source markdown from preprocessed output paths.

#### Version-aware globals

**Built-in version variables on all pages** — added global runtime attributes:
- `DOCSLIT_VERSION`
- `DOCSLIT_BRANCH`

These are available to all pages (dev/build/versioned branch rendering), so docs can expose current version context in prose.

#### Validation and docs authoring

**Preprocessor policy checks in `docslit validate`** — validate now catches:
- invalid include paths and missing include targets
- disallowed nested includes in reusable files
- invalid variable declaration names and unresolved placeholders
- frontmatter in reusable files (warned and ignored)

#### Performance

**Preprocessor fast-path** — pages that contain none of `<wc-include`, `<wc-var ... value=`, `{{...}}`, or `pass:[...]` now skip preprocess work entirely.

**Parallel builds and caching** — page builds now run in parallel, Shiki syntax highlighting results are cached, languages are loaded lazily on demand, and the dev server caches build artifacts. Build timing is reported for visibility into build performance.

**Reduced CLS and render-blocking resources** — `docslit-app.js` is now deferred and Google Fonts CSS is loaded asynchronously. Metric-matched font fallbacks (Inter/JetBrains Mono) are added, and layout space is reserved for `wc-columns`, `wc-tiles`, `wc-tabs`, and `wc-accordion` before component upgrade to eliminate layout shifts.

#### Accessibility and SEO

**WCAG contrast improvements** — light-mode `--text3` darkened from `#999` to `#737373` across all components, teal accent darkened from `#4f98a3` to `#3d7a83` for WCAG AA compliance. Added `aria-label` to theme toggle button, fixed copy button `aria-label` to match visible text, and added `min-width`/`min-height` to menu button for touch target size compliance.

**Dynamic meta descriptions** — the SPA shell now includes a `<meta name="description">` from `config.description`, and updates it dynamically during SPA navigation in all three modes. Falls back to `config.description` when pages lack a frontmatter description.

### Bug fixes

**Include false positives in code examples** — nested include detection now ignores include literals inside fenced/inline code and code components in reusable files, preventing false errors when documenting include syntax.

**Inline formatting regressions resolved with explicit escape** — reverted aggressive inline-code suppression and replaced it with opt-in `pass:[...]` behavior for literal output control.

**Validator relative link resolution** — internal links using relative paths are now resolved correctly during validation. Reusable files under `docs/_reusables/` are excluded from validation to prevent false positives.

---

## 0.1.7

### What's new

#### Syntax highlighting

**Shiki syntax highlighting** — code blocks now use Shiki for build-time syntax highlighting with dual-theme support (`github-dark` and `github-light`). Blocks with recognised languages get highlighted spans injected at parse time, so there's no client-side highlighting cost. Blocks containing `{{VAR}}` patterns fall back to plain text so interactive variable substitution still works. Fenced code block info strings now support `filename="..."` metadata, which is passed through to `wc-code-block`.

**Code components follow the page theme** — `wc-code-block` and `wc-code-group` now inherit the page's light/dark theme via CSS custom properties. A `MutationObserver` watches the root `<html>` class and syncs Shiki's dual-theme colour tokens automatically. Users can still force a specific theme on any individual component with `theme="light"` or `theme="dark"`.

**Code theme toggle** — a kebab menu (⋮) on every code block and code group lets users switch all code components between light and dark mode. The preference is saved to `localStorage` and applied on future visits. The page theme remains independent — this only affects code components.

**Copy button on code groups** — `wc-code-group` now has a copy button matching `wc-code-block`, so users can copy the active tab's code without selecting text.

**Opt-in line numbers** — add `linenumbers="true"` to any `<wc-code-block>` or fenced code block (` ```js linenumbers="true" `) to display a non-selectable line number gutter. Line numbers are off by default and only appear when explicitly requested.

#### Save as PDF

**Client-side PDF export** — a "Save as PDF" button appears in the page meta bar (alongside "Copy as Markdown" and "View as Markdown"). It calls `window.print()` with `@media print` styles that produce clean output:
- Navbar, sidebar, table of contents, and page chrome are hidden
- Accordions and expandables are forced open so no content is lost
- All tab panels are shown sequentially with labelled headers
- Page breaks are prevented inside code blocks, tables, images, and components

Works in both static builds and the dev server.

#### OpenAPI integration

**Spec-driven API reference documentation** — docslit can now generate complete API reference docs from an OpenAPI 3.x specification file. A new `docslit openapi scaffold` command reads your spec, creates one Markdown page per endpoint in `docs/api/`, generates an introduction page from the spec's `info` block, and wires up `docslit.json` with the OpenAPI config and a fully structured sidebar.

Each generated page contains a `<wc-endpoint ref="operationId">` tag that is resolved against the loaded spec at build time and in the dev server. Resolution injects all endpoint data automatically:

- **Path-level parameters** merged into every operation (e.g. shared headers like `X-Request-ID`), following the OpenAPI spec's override rules
- **All request body content types** — not just `application/json` but also `application/x-www-form-urlencoded`, `multipart/form-data`, etc.
- **Recursive schema walking** — nested objects and array items are walked up to 4 levels deep, rendered as collapsible sections
- **Schema composition** — `allOf`, `anyOf`, and `oneOf` schemas are resolved and merged
- **Field constraints** — `maxLength`, `minLength`, `minimum`, `maximum`, `pattern`, `enum`, `format`, `default`, `example`, `deprecated`
- **Response schemas** — success response body fields are extracted and rendered with the same nested/collapsible treatment
- **Request and response examples** from the spec are rendered in the examples panel
- **Security requirements** — operation-level and global security are passed through

Parameters are grouped by location into separate sections: Headers, Path Parameters, Query Parameters, Cookie Parameters, and Body (with the content type shown in the title).

**Sidebar hierarchy from spec metadata** — the scaffold command builds sidebar structure from `x-tagGroups` (top-level groups), tags (sub-sections), and operations (individual pages). Each sidebar entry shows the operation summary as the display title with an HTTP method badge (GET, POST, PUT, DELETE, PATCH) aligned to the right.

**OpenAPI overlays** — configure an overlay file to customize descriptions, add examples, or inject `x-docslit-examples` without modifying the original spec:

```json
{
  "openapi": {
    "spec": "api-spec.yaml",
    "overlay": "overlay.yaml"
  }
}
```

**Custom code examples** — add tabbed code examples to any endpoint using the `x-docslit-examples` vendor extension in your spec or overlay.

**`layout: api` frontmatter** — pages with `layout: api` get a three-column layout with a wider content area and an examples panel on the right. Set automatically by the scaffold command.

**`--new-only` flag** — run `docslit openapi scaffold --new-only` to only create pages for operations that aren't already documented. Scans existing `docs/` files for `<wc-endpoint ref>` tags to detect coverage.

#### Enriched Markdown for AI agents

**API pages serve enriched Markdown** — when an AI agent requests an API page via `Accept: text/markdown` or fetches the `.md` URL directly, it receives fully rendered documentation with parameter tables, request body field trees, response schemas, and JSON examples — instead of the raw `<wc-endpoint ref="...">` tag. This works in both the dev server and static builds. Non-API pages serve their original Markdown source as before.

#### AI agent discovery

**MCP server** — static builds now generate a standalone `mcp-server.js` that implements the Model Context Protocol over stdio. Provides three tools (`list_pages`, `get_page`, `search_docs`) with zero additional dependencies — just Node.js. Compatible with Claude Code, Claude Desktop, Cursor, and any MCP client.

**.well-known/agent.json** — static builds generate a machine-readable agent discovery file listing all available endpoints: `llms.txt`, search index, Markdown URLs, content negotiation, and page slugs. Agents can fetch this single file to learn how to interact with your docs.

**Content negotiation** — AI agents can request any page URL with `Accept: text/markdown` to receive raw Markdown instead of HTML. The dev server handles this natively. For static builds, docslit generates platform-specific middleware: `_middleware.js` for Cloudflare Pages and Netlify edge functions, and `vercel.json` with header-based rewrites for Vercel.

#### AI skills

**Two skill files for AI coding agents** — `docslit-author` teaches agents how to write valid DocsLit pages (all 51 components with syntax, attributes, nesting rules, frontmatter schema, config format). `docslit-migrate` teaches agents how to convert MDX and Mintlify docs (component mapping, attribute renames, icon conversions, common pitfalls). Both are plain Markdown files that work with Claude Code, Cursor, Windsurf, or any agent that reads instruction files.

#### Navigation and layout

**Hybrid sidebar** — sites with both regular documentation pages and an OpenAPI spec now get a dual-sidebar mode. "API Reference" and "Documentation" links in the nav toggle between separate sidebars. The scaffold command no longer creates phantom introduction pages when docs already exist.

**Mobile API examples** — on screens ≤1280px, API examples now appear below the main content instead of being hidden entirely.

#### Component upgrades

**`wc-field` redesign** — single-column Stripe-style layout with inline "Show/Hide child attributes" toggle and bordered nested containers. Enum values render in a dedicated "Possible enum values" box. The Responses tab in API pages is now labelled "Status codes", and HTML tags are stripped from OpenAPI spec descriptions.

**`wc-field` enhancements** — new attributes: `in` (parameter location badge), `format`, `enum`, `pattern`, `minimum`, `maximum`, `minlength`, `maxlength`, `example`, `collapsible` (expandable nested fields), and `description` (supports inline Markdown: bold, italic, code, links). Constraint values display beneath the field name.

**`wc-fields` title** — the section header now uses the `title` attribute instead of hardcoding "Parameter". Spec-driven pages show contextual titles like "Headers", "Query Parameters", or "Body application/json".

**`wc-endpoint` enhancements** — new attributes: `ref` (OpenAPI operationId for spec resolution), `summary`, `description` (supports inline Markdown), `security`. Shows both summary and description when both are present.

**`wc-response-fields` title** — response field sections now support a `title` attribute for contextual headers like "Response body application/json".

### Bug fixes

**Sidebar filter preserves method badges** — the filter was using `textContent` which included badge text (e.g. "Create a userPOST"), then destroying the badge HTML on restore. Now targets the `.api-nav-label` span for label capture and highlight, leaving method badges intact.

**YAML frontmatter escaping** — the scaffold command now properly escapes frontmatter values containing special YAML characters (colons, quotes, brackets, etc.) to prevent parse errors.

**Line numbers removed from code blocks** — automatic line numbers on `wc-code-block` have been removed. The count could drift out of sync with the actual content in certain rendering scenarios, and the feature added visual noise without clear benefit.

**Stale API examples cleared on navigation** — switching between API pages in the SPA no longer shows leftover request/response examples from the previous page.

**Code group dropdown clipping fixed** — the theme toggle dropdown in `wc-code-group` was being clipped by the tab bar's `overflow-x` scrolling context. The scrolling is now scoped to the inner tab container so the dropdown renders above it correctly.

---

## 0.1.6

### What's new

#### Drop-in MDX support

**PascalCase tags work directly in `.md` files** — Mintlify-style component names (`<Tip>`, `<Card>`, `<Steps>`, `<CardGroup>`, `<Accordion>`, etc.) are now recognised at parse time and rewritten to the canonical `wc-*` form before rendering. Most Mintlify and Fern projects can be moved over without touching their source files. The conversion happens in two layers:

1. **Explicit alias map** — ~25 known Mintlify/MDX component names map to their docslit equivalents, including attribute renames (e.g. `<Card icon="...">` → `<wc-card icon-name="...">`, with Font Awesome icon names mapped to Lucide where possible) and special handling (`<Tooltip>` and `<Snippet>` unwrap; `<Icon>` is removed in favour of using `<wc-icon>` directly).
2. **Convention fallback** — any unmapped PascalCase tag is rewritten to `wc-kebab-case`. So a custom `<MyWidget>` becomes `<wc-my-widget>`, automatically picking up a registered custom component if one exists.

`docslit validate` warns on PascalCase tags that resolve to a `wc-*` component which isn't registered, so unsupported components surface at validate time rather than as a blank element in the browser.

This is purely additive — the canonical `wc-*` syntax keeps working unchanged, and both styles can be mixed in a single file. JSX expressions (`{props.foo}`), `import`/`export` statements, and JS-valued attributes are not supported; for those, run `docslit import` for a deep one-time conversion.

#### Navigation and layout

**On-this-page active section tracking** — the right-hand TOC now shows a vertical guide line with a colored accent that follows the user as they scroll. The active section updates via `IntersectionObserver` (no layout thrashing), and clicking a TOC item highlights it instantly without waiting for the smooth-scroll to finish. Sub-headings (h3) are visually indented under their parent h2.

**Scrollbar polish** — fixed a layout flash that occurred when navigating between pages: `loadPage` briefly emptied the content, the browser dropped the scrollbar, the viewport widened by a few pixels, and then snapped back. Now `scrollbar-gutter: stable` reserves the gutter at all times, so SPA page swaps don't reflow.

**Auto-hiding scrollbar** — the document scrollbar is now transparent by default and only fades in while the user is actively scrolling or has moved the mouse to within 24px of the right edge. Replaces the macOS overlay scrollbar fade-in/out, which used to flash visibly during navigation. Disabled animation under `prefers-reduced-motion`.

#### Multi-version documentation

**Multi-version documentation support** — docslit now supports hosting multiple versions of documentation on a single site with a version selector. Versions map to git branches, so teams can maintain separate branches for each product release (e.g. `docs-v1`, `docs-v2`) and build them into a unified site with shareable versioned URLs like `/v2/getting-started`.

This feature is fully opt-in. Add a `versions` block to `docslit.json` to enable it:

```json
{
  "versions": {
    "default": "v2",
    "list": [
      { "version": "v1", "branch": "docs-v1", "tag": "Legacy" },
      { "version": "v2", "branch": "main", "tag": "Latest" }
    ]
  }
}
```

Key capabilities:
- **Deduplicated builds** — the default version is built fully; other versions only build pages that actually differ (detected via `git diff`). Shared pages are stored once and referenced via a `_manifest.json` fallback, keeping storage costs and build times minimal.
- **Version selector** — a dropdown appears in the nav bar showing all versions with optional tags (Latest, Legacy, Deprecated, etc.). Switching versions preserves the current page context.
- **Versioned URLs** — every page gets a version prefix (`/v1/page`, `/v2/page`) for direct linking. The root URL redirects to the default version.
- **Dev server support** — the dev server serves the current branch with full hot-reload. Other versions are available read-only via `git show` from their branches.
- **Per-version sidebars** — each version can have its own sidebar navigation, read from that branch's `docslit.json`.
- **llms.txt** — each version gets its own `llms.txt` and `llms-full.txt`.

#### Search and navigation

**Full-text search** — a Cmd+K / Ctrl+K search modal is now built into the nav bar. It uses FlexSearch (loaded lazily from esm.sh on first open) to search across all pages with instant prefix-matched results as you type. Results are grouped by sidebar section with highlighted matches, and support full keyboard navigation (arrow keys, Enter, Escape).

The search index (`search-index.json`) is generated at build time alongside `llms.txt` in the same pass — zero extra file reads or iteration. Estimated overhead: ~2-5 KB per page (plain text only, no HTML markup). Works across all three modes:
- **Static** — fetches `search-index.json` on first search open
- **Dev** — fetches from a live `/api/search-index` endpoint that rebuilds on every request (always fresh)
- **Offline** — index inlined into the page as `window.__DOCSLIT_SEARCH_INDEX__`

**Sidebar filter** — a filter input is now fixed at the top of the sidebar. As you type, non-matching pages are hidden instantly and matching text is highlighted in yellow. A clear button appears when the filter is active, and a friendly empty state is shown when no pages match. Works on both desktop and mobile sidebar.

**Sidebar filter keyboard navigation** — the sidebar filter input now supports full keyboard navigation. Arrow Down/Up moves through matching results with a visible highlight, Enter opens the selected page (or the only remaining match), and Escape clears the filter. The selection resets on each keystroke so navigation always starts fresh after typing.

**404 page** — navigating to a non-existent page now shows a styled 404 page with the missing slug, a "Go to first page" link, and a "Search docs" button that opens the Cmd+K search modal. Replaces the previous plain-text error message across all three rendering modes (dev, static, offline).

#### Static builds and SEO

**Per-route HTML pages** — static builds now generate a full HTML file for every page route (e.g. `dist/0.1/introduction.html`) instead of a single SPA shell. Each page includes the complete shell structure (nav, sidebar, content, TOC) with pre-rendered content visible before JavaScript loads. Shared CSS and JavaScript are externalized into `docslit.css`, `docslit.js`, and `docslit-app.js` to avoid duplication. This means the built site works on any static host (Netlify, Vercel, GitHub Pages, S3, Cloudflare Pages) without SPA fallback configuration or rewrite rules.

**robots.txt** — static builds now generate a `robots.txt` at the site root with explicit `Allow: /` rules for all crawlers, plus named entries for AI-specific bots (GPTBot, Claude-Web, Google-Extended, OAI-SearchBot, PerplexityBot, Applebot-Extended). References `sitemap.xml` and `llms.txt` when a site URL is configured. Versioned builds list per-version sitemaps.

**sitemap.xml** — static builds now generate an XML sitemap (per the sitemaps.org specification) listing the homepage and all documentation pages with `<lastmod>` dates. Requires `url` in `docslit.json` to produce absolute URLs. Versioned builds generate a separate sitemap per version directory.

**Open Graph and Twitter Card meta tags** — every page now includes `og:title`, `og:description`, `og:url`, `og:type`, `og:site_name`, and `twitter:card` / `twitter:title` / `twitter:description` tags. A `<link rel="canonical">` tag is also added when a site URL is configured.

**Structured data (JSON-LD)** — every page now includes a `<script type="application/ld+json">` block with a `TechArticle` schema containing the page headline, description, URL, and parent site reference.

#### Variable substitution

**Fenced code block variables** — fenced code blocks (` ```lang `) are now rendered as `<wc-code-block>` elements instead of plain `<pre><code>`. This means `{{VAR}}` placeholders in fenced code blocks are now substituted reactively when the user edits a `<wc-var>` on the page. Copy buttons and line numbers are also now available on all code blocks automatically.

**Inline variable references** — `{{VAR}}` patterns in regular Markdown prose are now automatically converted to `<wc-var name="VAR" readonly>` elements. These display the current variable value inline and update reactively when the variable is changed elsewhere on the page. Variables inside `<wc-code-block>` are left as-is since the component handles its own substitution.

#### Markdown source buttons

**Copy as Markdown / View as Markdown** — every page now shows "Copy as Markdown" and "View as Markdown" buttons in the page meta bar (next to reading time). Copy fetches the raw `.md` source and copies it to the clipboard. View opens the `.md` file in a new tab. Works across dev, static, and offline modes.

**Markdown files at page-level paths** — static builds now place `.md` source files alongside their HTML pages (e.g. `/0.1/introduction.md`) instead of in a `/docs/` subdirectory. The `llms.txt` URLs and SPA fetch paths are updated to match.

#### Nested page IDs

**Folder-based page organization** — page IDs in `docslit.json` now support folder paths (e.g. `getting-started/introduction`). The sidebar strips folder prefixes from labels, showing just the page name. Breadcrumbs include the sidebar group (e.g. "Getting Started > Introduction"). All internal link resolution, `.md` file serving, and static builds work with nested paths.

#### Bug fixes

**`ParamField` / `ResponseField` mappings corrected** — these were pointing at `wc-param` and `wc-response-field`, neither of which is a registered component. They now correctly map to `wc-field`, with the user wrapping groups in `<wc-fields>` or `<wc-response-fields>` themselves (Mintlify has no equivalent wrapper concept). Affects both the parse-time bridge and `docslit import`.

**Validator inline-code consistency** — the unknown-component check now strips inline backtick spans alongside fenced code blocks. Documentation pages that mention a component by name (e.g. `` `<wc-foo>` `` in a table cell) no longer trigger false-positive warnings.

**Validator built-in registry refreshed** — the `BUILTIN_COMPONENTS` set used by validate had drifted from the actual registered components: it referenced several non-existent tags (`wc-codeblock`, `wc-image`, `wc-video`, `wc-math`, `wc-if`, `wc-divider`, `wc-spacer`, `wc-table-row`, `wc-table-cell`) and was missing real ones (`wc-accordion-group`, `wc-icon`, `wc-files`, `wc-tree-item`, `wc-color`, `wc-schema`, `wc-endpoint`, `wc-runnable-endpoint`, `wc-prompt`, `wc-tile`, `wc-version`, `wc-visibility`, `wc-view-panel`, `wc-code-tab`, `wc-fields`, `wc-response-fields`, `wc-field`, `wc-alert`). The set now mirrors `buildComponents()` exactly.

**SPA navigation component rendering** — fixed an issue where web components (`<wc-*>` tags) were stripped during client-side navigation. DOMPurify is now configured to preserve custom elements matching `^wc-` with all attributes.

**Tiles grid layout** — fixed `wc-tiles` overlapping by using CSS grid on the host element directly. Removed the `height:100%` on inner anchors that caused row height miscalculation. Tiles now default to `auto-fill` columns with a 220px minimum when `cols` is not specified.

#### Import improvements

**Import versioning** — the Mintlify import tool now detects versioned navigation (`navigation.versions` in `mint.json`) and offers four strategies:
1. **Branch-based versioning (recommended)** — automatically creates git branches per version, distributes the right pages to each branch, and writes the versioning config.
2. **Keep only latest** — imports just the default version's pages.
3. **Merge all versions** — flattens everything into a single unversioned site.
4. **Skip** — imports all files without versioning config for manual setup later.

**Expanded import detection** — the import tool now recognises 11 documentation frameworks: Mintlify (including `docs.json` and `.mintlifyignore`), Fern, GitBook (including `.gitbook.yaml`), Docusaurus, MkDocs, Sphinx, ReadMe, VuePress, VitePress, Starlight (Astro), and Nextra. Previously only Mintlify, Fern, and GitBook were detected.

**Mintlify tabbed navigation support** — the import tool now correctly handles Mintlify's `navigation.tabs` config format, where groups are nested inside tabs. Previously this caused a crash.

**Import resilience** — the import pipeline no longer crashes on unexpected config structures, malformed navigation, or inaccessible files. Each phase (detection, file conversion, sidebar building, asset copying) now degrades gracefully with a warning instead of a stack trace. If sidebar parsing fails, it falls back to auto-discovery from converted files.

**Orphaned page detection** — after import, any converted files not referenced in the source navigation are added to an "Other Pages" sidebar group and flagged in the report. This prevents silently losing pages that exist on disk but weren't in the original site's nav config.

**Icon support for imported docs** — Mintlify icon names (Font Awesome) are now mapped to built-in Lucide icons where a match exists (e.g. `sliders` → `settings`, `bolt` → `zap`). For icons without a Lucide equivalent, `wc-icon` fetches the individual SVG from Font Awesome's CDN at runtime and renders it inline — no CSS stylesheet needed, works inside any shadow DOM, and each SVG is cached after first fetch.

#### Accessibility

**Comprehensive WCAG 2.1 AA improvements** across the shell and all interactive components:
- Skip-to-content link for keyboard users
- Focus trap in search modal with focus return on close
- `prefers-reduced-motion` support — disables all animations and transitions
- `prefers-contrast` support — boosts borders and text in high contrast mode
- Visible focus indicators (`focus-visible` outlines) on all interactive elements
- ARIA tablist/tab/tabpanel pattern with arrow key navigation on tabs, views, and code groups
- Keyboard support (Enter/Space) on expandable, accordion, directory, and tree item toggles
- Combobox pattern with `aria-activedescendant` on search input, `role="option"` on results
- Semantic `<main>` and `<nav>` landmarks
- Content links underlined by default for color-independent distinguishability
- Appropriate ARIA roles on callouts (`role="alert"` for warnings/errors), version selectors (`aria-pressed`), and copy buttons (dynamic `aria-label`)

#### Components

**Accordion group component** — a new `wc-accordion-group` component visually connects adjacent accordions into a unified group with shared borders and rounded corners on the first and last items. The import tool now maps Mintlify's `<AccordionGroup>` to this component instead of stripping it.

#### Security

**Security improvement** — all git operations now use `isomorphic-git` (pure JavaScript) instead of shelling out to the `git` CLI via `execSync`. This eliminates any command injection risk from branch names or file paths, and removes the requirement for git to be installed on the system.

---

## 0.1.5

### What's new

**Client-side markdown rendering** — Published sites now fetch `.md` files on-demand and render them in the browser using `marked` and `DOMPurify` from esm.sh. The local dev server now also serves raw markdown at both `/page.md` and `/docs/page.md`, so agents and local tooling can fetch source files directly in development.

**LLMs.txt improvements** — Generated `llms.txt` files now include a short header note showing where raw markdown lives for each page using the `{slug}.md` URL pattern, making it clearer for agents how to fetch source content page-by-page.

**Build output accuracy** — Fixed a unit mismatch in `getDirSize` that caused the reported distribution size to be ~1000x smaller than actual.

**Import robustness** — The import tool now gracefully handles malformed MDX frontmatter and JSX expressions:
- Wraps gray-matter parsing in try/catch with regex fallback for files with invalid YAML
- Strips frontmatter values containing HTML/JSX to prevent downstream serialization failures
- Removes inline JSX interpolations `{…}` that aren't inside code blocks or spans
- Falls back to JSON.stringify for frontmatter values that js-yaml can't handle

**Dependency updates** — Replaced `archiver` with `fflate` for zip creation, making the client-side publish consistent with server-side extraction. Publish output now shows both compressed and uncompressed sizes.

---

## 0.1.4

### What's new

**Changelog** — docslit now ships with a changelog so you always know what's new and what changed between versions, written in plain language.

**Component polish**
- `wc-view-panel` — content inside tabbed panels now has correct padding and no longer touches the edges.
- `wc-tree` — lines between items now connect properly using a monospace font and tightened row spacing.
- `wc-files` — highlighted file names are now readable in light mode.
- `wc-anchor` — fixed a layout bug where inline elements like `id` and code snippets were stacking vertically instead of flowing as text.

**Security hardened** — Several security improvements were made under the hood: the local dev server now blocks attempts to read files outside your docs folder, and all page metadata is properly sanitised before being shown in the browser. Your auth token is also stored with restricted file permissions.

**Shareable anchor links** — clicking any heading in the "On this page" sidebar now updates the browser address bar with the anchor fragment so you can copy and share a direct link to any section.

---

## 0.1.3

### What's new

**Open source licence added** — docslit is now officially licensed under the GNU Affero General Public License v3.0 (AGPL-3.0). Free for personal and open source projects. The docs you generate with docslit are always yours — the licence only applies to the tool itself.

---

## 0.1.2

### What's new

**Cards with icons** — `wc-card` and `wc-tile` now support an `iconName` attribute so you can add a built-in icon to any card without writing extra markup.

**Dark and light mode across all components** — Every built-in component now correctly responds to the site's dark/light theme toggle. Switching themes updates colours across the entire page instantly, including code blocks, callouts, cards, and navigation.

**Mobile sidebar** — The navigation sidebar now works on phones and tablets. A hamburger menu button appears on small screens, the sidebar slides in as an overlay, and tapping outside closes it.

**Smarter page loading** — Navigating between pages updates the browser address bar correctly so the back button works as expected and pages can be bookmarked.

**Vendor bundles ship locally** — Lit (the web component library powering docslit's built-in components) is now bundled locally instead of loaded from a CDN. Your docs work fully offline and there are no external network requests.

---

## 0.1.1

### What's new

**Code blocks just work** — `wc-code-block` now captures the raw source text of its children before the browser renders them. This means code examples display as literal source code, not as rendered HTML — no more angle brackets disappearing or tags being interpreted.

**Media, navigation, and utility components** — A full set of new built-in components was added:
- File trees (`wc-files`, `wc-dir`, `wc-file`) for showing project structure
- Visual trees (`wc-tree`, `wc-tree-item`) for hierarchy diagrams
- Download buttons (`wc-download`) for linking to files
- Copy-to-clipboard (`wc-copy`) for code snippets and tokens
- Anchor links (`wc-anchor`) for deep-linking to any paragraph
- Version badges (`wc-version`, `wc-versions`) for API or release documentation

**Preview server** — A built-in preview script lets you browse all the built-in component examples locally before building your docs.

---

## 0.1.0 — Initial release

docslit is a documentation framework built for the modern web. Write your content in Markdown, drop in web components for rich interactive elements, and get a fast, self-hosted docs site with no build step required.

**What you get out of the box:**
- A local dev server with live reload
- A static site builder that outputs plain HTML — host anywhere
- A full library of built-in web components for callouts, tabs, cards, steps, code blocks, and more
- A migration tool to import existing Mintlify, Fern, or GitBook projects
- A validator that checks for broken links, missing pages, and frontmatter errors
- Cloud publishing with a single command
