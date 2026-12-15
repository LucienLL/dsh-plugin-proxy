import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const clientSource = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
const insert = patch.split(/^\s*-\s*insert:\s*$/m)[1] ?? patch
const rowId = insert.match(/^\s*-\s*id:\s*['"]?([^'"\s#]+)['"]?\s*$/m)?.[1]
assert.ok(rowId, 'cordis.patch.yml must declare the proxy row id')
const expectedRowConfigKey = `${pkg.name}#${rowId}`

/** Load the hand-written browser bundle with the module loader shim. */
function loadClient() {
  let registration
  const context = vm.createContext({
    window: {
      __ModuleLoader__: {
        load(value) {
          registration = value
        },
      },
    },
  })
  vm.runInContext(clientSource, context)
  assert.equal(registration?.id, 'dsh-plugin-proxy/client')
  return registration.factory((specifier) => {
    if (specifier === 'react') {
      return {
        useSyncExternalStore: (snapshot) => snapshot(),
        createElement: (type, props) => ({ type, props }),
      }
    }
    throw new Error(`unexpected client external: ${specifier}`)
  })
}

/**
 * A slot registry shaped like the real one: `inject` waits until the named
 * slot is declared, and a declaration replays pending callbacks.
 */
function createSlots() {
  const declared = new Set()
  const pending = new Map()
  const registrations = []
  return {
    registrations,
    declare(name) {
      declared.add(name)
      for (const callback of pending.get(name) ?? []) callback()
      pending.delete(name)
    },
    inject(slot, callback) {
      const run = () => {
        const dispose = callback()
        if (typeof dispose === 'function') registrations.push(dispose)
      }
      if (declared.has(slot)) run()
      else {
        const queue = pending.get(slot) ?? []
        queue.push(run)
        pending.set(slot, queue)
      }
    },
    register(options, Component) {
      registrations.push({ ...options, Component })
      return () => {}
    },
  }
}

test('browser face injects Cordis service names rather than package names', () => {
  const client = loadClient()
  assert.deepEqual(Array.from(client.inject), ['slots'])
})

test('DSH 0.2 (settings.plugins.tab): sidebar switch and Plugins settings card', () => {
  const client = loadClient()
  const slots = createSlots()
  const scope = { getSnapshot() {}, subscribe() {}, set() {} }
  const ctx = {
    slots,
    inject(names, cb) {
      if (names[0] === 'configForms') {
        cb({ slots, configForms: { get: (id) => { assert.equal(id, 'proxy'); return scope } } })
      }
    },
  }
  client.apply(ctx)
  slots.declare('sidebar.footer.action')
  slots.declare('settings.plugins.tab')
  assert.ok(slots.registrations.some(row => row.name === 'sidebar.footer.action' && row.id === 'proxy-toggle'))
  const card = slots.registrations.find(row => row.name === 'settings.plugins.tab')
  assert.ok(card)
  assert.equal(card.id, 'proxy')
  assert.equal(card.key, 'proxy')
  assert.equal(card.label, '代理')
  assert.equal(card.Component({ view: 'summary' }), null)
  assert.ok(card.Component({ view: 'page' }))
  assert.equal(slots.registrations.some(row => row.name === 'plugins.row.config'), false)
})

test('DSH 0.3 (plugins.row.config): sidebar switch and plugin-manager row card', () => {
  const client = loadClient()
  const slots = createSlots()
  const scope = { getSnapshot() {}, subscribe() {}, set() {} }
  const ctx = {
    slots,
    inject(names, cb) {
      if (names[0] === 'configForms') {
        cb({ slots, configForms: { get: (id) => { assert.equal(id, 'proxy'); return scope } } })
      }
    },
  }
  client.apply(ctx)
  slots.declare('sidebar.footer.action')
  slots.declare('plugins.row.config')
  assert.ok(slots.registrations.some(row => row.name === 'sidebar.footer.action' && row.id === 'proxy-toggle'))
  const card = slots.registrations.find(row => row.name === 'plugins.row.config')
  assert.ok(card)
  assert.equal(card.key, expectedRowConfigKey)
  assert.equal(card.Component({ view: 'summary' }), null)
  assert.ok(card.Component({ view: 'page' }))
  assert.equal(slots.registrations.some(row => row.name === 'settings.plugins.tab'), false)
})

test('legacy settingsScope host keeps the settings.plugin.item card', () => {
  const client = loadClient()
  const slots = createSlots()
  const scope = { getSnapshot() {}, subscribe() {}, set() {} }
  const ctx = {
    slots,
    inject(names, cb) {
      if (names[0] === 'settingsScope') {
        cb({ slots, settingsScope: { bind: (spec) => { assert.equal(spec.namespace, 'proxy'); return scope } } })
      }
    },
  }
  client.apply(ctx)
  slots.declare('sidebar.footer.action')
  slots.declare('settings.plugin.item')
  const card = slots.registrations.find(row => row.name === 'settings.plugin.item')
  assert.ok(card)
  assert.equal(card.key, 'proxy')
  assert.equal(card.Component({ view: 'summary' }), null)
  assert.ok(card.Component())
  assert.ok(slots.registrations.some(row => row.name === 'sidebar.footer.action'))
})
