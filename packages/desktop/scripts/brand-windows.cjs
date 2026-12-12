// Cross-build the same Windows resources on macOS and Windows without Wine.
// Uses the PE resource editor distributed with the pinned electron-builder.
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const builder = createRequire(require.resolve('electron-builder'));
const { NtExecutable, NtExecutableResource, Resource, Data } =
  createRequire(builder.resolve('app-builder-lib'))('resedit');

module.exports = async ({ appOutDir, packager }) => {
  const { productFilename, version } = packager.appInfo;
  const filename = productFilename + '.exe';
  const target = path.join(appOutDir, filename);
  const exe = NtExecutable.from(fs.readFileSync(target));
  const resources = NtExecutableResource.from(exe);
  const icon = Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'AgentAtlas.ico')));
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries, 1, 1033, icon.icons.map(i => i.data));
  const [vi] = Resource.VersionInfo.fromEntries(resources.entries);
  const [major, minor, patch] = version.split('-')[0].split('.').map(Number);
  vi.setFileVersion(major, minor, patch, 0, 1033);
  vi.setProductVersion(major, minor, patch, 0, 1033);
  vi.setStringValues({ lang: 1033, codepage: 1200 }, {
    FileDescription: 'AgentAtlas', ProductName: 'AgentAtlas', InternalName: filename,
    OriginalFilename: filename, CompanyName: 'AgentAtlas', FileVersion: version,
    ProductVersion: version, LegalCopyright: 'AgentAtlas contributors. Electron license in LICENSE.electron.txt',
  });
  vi.outputToResourceEntries(resources.entries);
  resources.outputResource(exe);
  fs.writeFileSync(target, Buffer.from(exe.generate()));
};
