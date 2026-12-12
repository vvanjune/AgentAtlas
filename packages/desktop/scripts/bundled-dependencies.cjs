// esbuild and Vite already bundle all application dependencies. Tell
// electron-builder to skip its extra node_modules copy and native rebuild.
module.exports = async () => false;
