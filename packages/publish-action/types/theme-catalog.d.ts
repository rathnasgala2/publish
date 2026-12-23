/**
 * Refuse a renderer older than the theme's floor, or one whose version is not
 * an exact `major.minor.patch`. A theme without a floor always passes.
 *
 * @param {string} themePackage the selected theme package name
 * @param {unknown} templateVersion the renderer version the build uses
 * @param {string} diagnosticPrefix stable caller-specific error prefix
 * @returns {void}
 */
export function requireTemplateForTheme(themePackage: string, templateVersion: unknown, diagnosticPrefix: string): void;
/**
 * @param {string} packageName a theme package name
 * @returns {ThemeCatalogEntry | undefined} its catalog entry, if shipped
 */
export function findThemeCatalogEntry(packageName: string): ThemeCatalogEntry | undefined;
/**
 * Fail closed unless a lock theme byte-equals one complete catalog row.
 *
 * @param {Record<string, unknown>} row lock `theme` object
 * @param {string} diagnosticPrefix stable caller-specific error prefix
 * @returns {ThemeCatalogEntry} the matching catalog entry
 */
export function requireThemeArtifact(row: Record<string, unknown>, diagnosticPrefix: string): ThemeCatalogEntry;
/**
 * The package-name part of an `appearance.json` `theme` value
 * (`@scope/name@range` or `@scope/name`).
 *
 * @param {string} themeSpecifier the appearance `theme` value
 * @returns {string} the package name without its range
 */
export function themePackageNameOf(themeSpecifier: string): string;
/**
 * The exact theme catalog this generation-4 toolchain can render: one entry per
 * theme package the repository root installs (`package.json` `devDependencies`,
 * exact-pinned, resolved from the public registry) and
 * `scripts/sandbox-build.sh` exposes to `theme-bridge.js` through
 * `WORKSPACE_ROOT=<toolchain>/node_modules/@rathnasgala2`. Each entry states
 * the block an author repository's `gala.lock.json` `theme` member must carry
 * for that theme.
 *
 * `integrity` is the lowercase hex SHA-256 of the registry tarball
 * (`lock:2.0.0`'s `digest` shape, `sha256:<64 hex>`), cross-checked against the
 * registry's `dist.integrity`. The build does not recompute it from installed
 * bytes: it only checks the resolved package's `name`/`version` and
 * `theme.json` identity; the digest travels into provenance and the
 * authorization input unchanged. The workspace test `theme-catalog.test.js`
 * keeps this table equal to the installed packages and the lockfile.
 *
 * `contractVersion` is the theme CONTRACT version (`theme.json` `contractVersion`, which the pinned template compares
 * with its published styling contract), never the package version; the
 * package version and the contract version are independent.
 *
 * @module
 */
/** The registry every catalog entry was published to. */
export const THEME_REGISTRY: "https://registry.npmjs.org/";
/**
 * @typedef {object} ThemeCatalogEntry
 * @property {string} package npm package name
 * @property {string} version exact installed version
 * @property {string} integrity `sha256:<hex>` of the registry tarball
 * @property {string} registry registry URL
 * @property {string} contractVersion the theme contract version (`theme.json` contractVersion)
 * @property {string} compatibleWith semver range over the contract version
 */
/** @type {readonly ThemeCatalogEntry[]} */
export const THEME_CATALOG: readonly ThemeCatalogEntry[];
/**
 * The oldest renderer (`@rathnasgala2/template`) that can draw a theme whose
 * page composition older renderers do not know. A theme's own `templateRange`
 * (`^4.4.0` for Storybook) does not protect here: the styling contract did not
 * change, so an older renderer accepts the theme's files and silently draws an
 * ordinary site. Only themes listed here carry a floor; every other theme is
 * drawn by any renderer its `templateRange` admits.
 *
 * Storybook has no older release and no older-contract row, so this floor is
 * the only renderer guard it needs. The table is separate from
 * {@link THEME_CATALOG} on purpose: a lock's `theme` block must equal a
 * catalog row member for member, so the floor cannot be a row member.
 *
 * @type {Readonly<Record<string, string>>}
 */
export const THEME_TEMPLATE_FLOORS: Readonly<Record<string, string>>;
export type ThemeCatalogEntry = {
    /**
     * npm package name
     */
    package: string;
    /**
     * exact installed version
     */
    version: string;
    /**
     * `sha256:<hex>` of the registry tarball
     */
    integrity: string;
    /**
     * registry URL
     */
    registry: string;
    /**
     * the theme contract version (`theme.json` contractVersion)
     */
    contractVersion: string;
    /**
     * semver range over the contract version
     */
    compatibleWith: string;
};
