import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { VERSION } from '../src/index.js'

const root = new URL('../', import.meta.url)
const pkg = JSON.parse(await readFile(new URL('package.json', root), 'utf8'))

test('core VERSION matches package.json version', () => {
  assert.equal(VERSION, pkg.version)
})

test('ships no runtime dependencies', () => {
  for (const field of ['dependencies', 'optionalDependencies', 'bundleDependencies', 'bundledDependencies']) {
    const value = pkg[field]
    assert.ok(value === undefined || Object.keys(value).length === 0, `${field} in package.json must stay empty`)
  }
})

test('every export target exists, with types made beside it in types/', async () => {
  for (const entry of Object.values(pkg.exports)) {
    const target = typeof entry === 'string' ? entry : entry.default
    // A wildcard target only needs its folder to exist.
    const path = target.includes('*') ? target.slice(0, target.lastIndexOf('/') + 1) : target
    await assert.doesNotReject(stat(new URL(path, root)), `missing export target ${target}`)
    // types/ is made by npm run types when packing, so the test checks where it points, not that it is there.
    if (typeof entry !== 'string') assert.equal(entry.types, target.replace('./src/', './types/').replace(/\.js$/, '.d.ts'))
  }
  assert.ok(pkg.files.includes('types'), 'the made types are packed')
  assert.equal('./renderer/*' in pkg.exports, false, 'internal renderer helpers stay private')
  assert.ok('./renderer/canvas2d' in pkg.exports && './renderer/svg' in pkg.exports && './renderer/webgl2' in pkg.exports)
})

test('.gitignore ignores only root /types/ and not test/types/', async () => {
  const ignore = await readFile(new URL('.gitignore', root), 'utf8')
  assert.match(ignore, /^\/types\/$/m)
  assert.doesNotMatch(ignore, /^types\/$/m)
})
