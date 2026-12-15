/** Optional real-host validation against a separately installed DSH 0.3 node_modules tree. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const source = process.env.DSH_TEST_SOURCE
if (source) {
  const scopeDir = existsSync(join(source, '@deepseek-ai'))
    ? join(source, '@deepseek-ai')
    : existsSync(join(source, 'dsh-settings'))
      ? source
      : join(source, 'node_modules', '@deepseek-ai')
  const packages = new Map()
  for (const entry of readdirSync(scopeDir)) {
    const manifest = join(scopeDir, entry, 'package.json')
    if (!existsSync(manifest)) continue
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
    packages.set(pkg.name, pathToFileURL(manifest).href)
  }
  registerHooks({
    resolve(specifier, context, next) {
      const pkg = specifier.split('/').slice(0, 2).join('/')
      return next(specifier, packages.has(pkg) ? { ...context, parentURL: packages.get(pkg) } : context)
    },
  })
}

test('DSH 0.3 settings.configure + Loader + tools contract', { skip: source ? false : 'set DSH_TEST_SOURCE to a DSH 0.3 node_modules directory' }, async () => {
  const { Context } = await import('@deepseek-ai/cordis')
  const { default: Loader } = await import('@deepseek-ai/cordis-plugin-loader')
  const { assertSupportedJsonSchema, validateJsonSchemaValue } = await import('@deepseek-ai/dsh-tools')
  const { getGlobalDispatcher } = await import('undici')
  const plugin = await import('../lib/index.js')

  const ctx = new Context()
  const tools = []
  const sections = []
  let configureCalls = 0
  ctx.provide('tools', { register: tool => { tools.push(tool); return () => {} } })
  ctx.provide('systemPrompt', { section: section => { sections.push(section); return () => {} } })
  ctx.provide('settings', {
    configure(presentation, owner) {
      configureCalls += 1
      assert.equal(presentation?.auto, false)
      assert.ok(owner?.ctx?.fiber, 'DSH 0.3 configure requires the plugin owner fiber')
      return () => {}
    },
    async update(id, patch) {
      const entry = ctx.loader.resolve(id)
      assert.ok(entry, `loader entry ${id} resolves`)
      await ctx.loader.update(id, { config: { ...entry.options.config, ...patch } })
    },
  })

  const previousProxy = process.env.HTTP_PROXY
  const savedDispatcher = getGlobalDispatcher()
  try {
    await ctx.plugin(Loader)
    ctx.loader.builtins.proxy = plugin
    await ctx.loader.root.update([{ id: 'proxy', name: 'cordis:proxy', config: {} }])
    await ctx.loader.await()
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(tools.length, 2)
    assert.equal(sections.length, 1)
    assert.equal(configureCalls, 1)
    for (const tool of tools) {
      assertSupportedJsonSchema(tool.output.schema)
      assert.equal(validateJsonSchemaValue(tool.parameters, tool.name === 'proxy_set' ? { enabled: true } : {}).length, 0)
      assert.equal(typeof tool.output.render, 'function')
      assert.equal(typeof tool.presentCall, 'function')
    }
    await ctx.loader.update('proxy', {
      config: { ...ctx.loader.resolve('proxy').options.config, mode: 'custom', customUrl: 'http://127.0.0.1:18999', systemPollMs: 0 },
    })
    await ctx.loader.await()
    await new Promise(resolve => setTimeout(resolve, 30))
    const setTool = tools.find(tool => tool.name === 'proxy_set')
    const statusTool = tools.find(tool => tool.name === 'proxy_status')
    const on = await setTool.execute({ enabled: true })
    assert.equal(on.active, true)
    assert.equal(process.env.HTTP_PROXY, 'http://127.0.0.1:18999')
    assert.notEqual(getGlobalDispatcher(), savedDispatcher)
    const status = await statusTool.execute({})
    assert.equal(status.active, true)
    assert.equal(status.mode, 'custom')
    const off = await setTool.execute({ enabled: false })
    assert.equal(off.active, false)
    assert.equal(process.env.HTTP_PROXY, previousProxy)
    assert.equal(getGlobalDispatcher(), savedDispatcher)
  } finally {
    await ctx.fiber.dispose()
  }
  assert.equal(process.env.HTTP_PROXY, previousProxy)
  assert.equal(getGlobalDispatcher(), savedDispatcher)
})
