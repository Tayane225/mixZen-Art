// Metro has to be told about the workspace twice: once so it will read files
// outside apps/mobile at all, and once so it can find dependencies that pnpm
// stores at the root instead of copying into this app.

const path = require('node:path');

const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '..', '..');

const config = getDefaultConfig(projectRoot);

// packages/core ships raw TypeScript and lives outside this app. Without it in
// watchFolders, Metro refuses to bundle the taxonomy and the language list, and
// would not notice an edit to either.
config.watchFolders = [workspaceRoot];

// pnpm symlinks each dependency into apps/mobile/node_modules but keeps the
// real files under <root>/node_modules/.pnpm. Metro resolves symlinks to their
// real paths, so a package reached that way looks to it like a root-level one.
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
];

// @repo/core is imported as '@repo/core/taxonomy.ts', which only resolves
// through the package's "exports" map. Expo enables this by default; it is
// stated here because this app's imports stop working if that default changes.
config.resolver.unstable_enablePackageExports = true;

module.exports = config;
