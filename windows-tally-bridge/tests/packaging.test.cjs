const test = require('node:test');
const assert = require('node:assert/strict');
const packageJson = require('../package.json');

test('Windows x64 builds include the named installer and portable executable', () => {
  const targets = packageJson.build.win.target.map((target) => typeof target === 'string' ? target : target.target);
  assert.deepEqual(targets, ['nsis', 'portable']);
  assert.equal(packageJson.build.win.executableName, 'PurchaseFlow-Tally-Bridge');
  assert.equal(packageJson.build.nsis.artifactName, 'PurchaseFlow-Tally-Bridge-Setup.exe');
  assert.equal(packageJson.build.portable.artifactName, 'PurchaseFlow-Tally-Bridge.exe');
  assert.equal(packageJson.build.directories.output, 'dist');
});

test('the installer creates machine, desktop, and Start Menu entries', () => {
  assert.equal(packageJson.build.nsis.perMachine, true);
  assert.equal(packageJson.build.nsis.createDesktopShortcut, true);
  assert.equal(packageJson.build.nsis.createStartMenuShortcut, true);
});