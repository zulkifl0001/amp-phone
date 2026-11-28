const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');
const fs   = require('fs');

const projectRoot   = __dirname;
const workspaceRoot = path.resolve(projectRoot, '..');

const config = getDefaultConfig(projectRoot);

// Only add workspace root to watchFolders / nodeModulesPaths when it actually
// contains a package.json (i.e. local monorepo dev). In EAS cloud builds the
// archive only contains the app/ directory, so the parent doesn't exist.
const workspaceNodeModules = path.resolve(workspaceRoot, 'node_modules');
const isMonorepo = fs.existsSync(path.resolve(workspaceRoot, 'package.json'));

if (isMonorepo) {
  config.watchFolders = [workspaceRoot];
  config.resolver.nodeModulesPaths = [
    path.resolve(projectRoot,  'node_modules'),
    path.resolve(workspaceRoot, 'node_modules'),
  ];
}

module.exports = config;
