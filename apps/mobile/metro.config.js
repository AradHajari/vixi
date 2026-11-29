// Expo's default config already handles pnpm monorepos (workspace root is in watchFolders,
// so ../../modules and ../../packages resolve). tsconfig "paths" aliases are honoured by Metro.
const { getDefaultConfig } = require("expo/metro-config");

module.exports = getDefaultConfig(__dirname);
