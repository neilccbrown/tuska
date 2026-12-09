// Loaded into the app's main process with `electron -r` when TUSKA_ELECTRON_HIDDEN=1 (see helpers.ts), so that running the
// Electron tests does not put windows on the developer's screen or steal focus. Test-only: nothing in the app knows.
// Hidden windows still run their pages, which Playwright drives as usual.
const Module = require('node:module')
const realLoad = Module._load
let patched
Module._load = function (request, ...rest) {
  const exported = realLoad.call(this, request, ...rest)
  if (request !== 'electron' || !exported || typeof exported !== 'object') return exported
  if (patched) return patched
  const Real = exported.BrowserWindow
  if (!Real) return exported
  // Not a subclass: Electron only lists (and sends to) windows made from its own class.
  for (const name of ['show', 'showInactive', 'focus', 'moveTop']) Real.prototype[name] = function () {}
  const Hidden = new Proxy(Real, {
    construct: (target, args) => Reflect.construct(target, [{ ...(args[0] ?? {}), show: false, skipTaskbar: true }], target),
  })
  patched = new Proxy(exported, { get: (t, k) => (k === 'BrowserWindow' ? Hidden : t[k]) })
  return patched
}
const electron = realLoad.call(Module, 'electron', null, false)
if (process.platform === 'darwin') electron.app.dock?.hide()
