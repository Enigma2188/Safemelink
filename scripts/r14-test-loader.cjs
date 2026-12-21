const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');

module.exports = function load(file, mocks = {}, extra = {}) {
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX},
  }).outputText;
  const api = {};
  vm.runInNewContext(js, {
    exports:api, require:name=>{assert.ok(Object.hasOwn(mocks,name),name);return mocks[name];},
    AbortController, setTimeout, clearTimeout, ...extra,
  },{filename:file});
  return api;
};
