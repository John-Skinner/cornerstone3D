// Jest config for the metadata package tests against the local dcmjs build.
//
// The working-tree package.json of each local @dcmjs-org package points require()
// at src/, which needs @babel/runtime that dcmjs does not install, so this maps
// @dcmjs-org/* to each package's built dist/index.cjs instead.
// Build dcmjs first (in /home/skinner/myPacs/client/dcmjs): pnpm run build
//
// Usage (from the cornerstone3D root):
//   npx jest -c scripts/jest.metadata.localdcmjs.config.js src/utilities/metadataProvider/combineFrameInstance.test.ts
//
// Undo: nothing to undo; just run jest without -c to use the repo's normal config.
const path = require('path');
const METADATA = path.resolve(__dirname, '../packages/metadata');
const DCMJS = '/home/skinner/myPacs/client/dcmjs';
const base = require(path.join(METADATA, 'jest.config.js'));

module.exports = {
  ...base,
  rootDir: METADATA,
  moduleNameMapper: {
    '^@dcmjs-org/(core|legacy|dicomdir|encapsulated|imaging|media|parser|video)$':
      `${DCMJS}/packages/$1/dist/index.cjs`,
    ...base.moduleNameMapper,
  },
};
