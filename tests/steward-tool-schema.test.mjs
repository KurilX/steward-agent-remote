import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTools } from '../dsh-steward/lib/tools.js'

function registerTools(withOrchestration) {
  const definitions = new Map()
  const tracked = new Map()
  const options = new Map()
  const unregistered = []
  const { dispose } = createTools({
    getStewardId: () => 'owner',
    ledger: { snapshot: () => ({ watch: {} }) },
    getCtx: () => ({
      tools: {
        register(definition, visibility) {
          definitions.set(definition.name, definition)
          options.set(definition.name, visibility)
          return () => unregistered.push(definition.name)
        },
      },
    }),
    ...(withOrchestration && {
      orchestration: { registerDefinition: def => tracked.set(def.name, def) },
    }),
  })
  return { definitions, tracked, options, dispose, unregistered }
}

// Mimic the provider that forwards the registered schema as-is.
function providerTools(definitions) {
  return JSON.parse(JSON.stringify([...definitions.values()].map(({name, description, parameters}) => ({
    type: 'function', function: {name, description, parameters},
  }))))
}

function validateShape(schema) {
  assert.ok(schema && typeof schema === 'object' && !Array.isArray(schema))
  if (schema.required !== undefined) {
    assert.equal(schema.type, 'object')
    assert.ok(Array.isArray(schema.required))
    assert.equal(new Set(schema.required).size, schema.required.length)
    for (const name of schema.required) {
      assert.equal(typeof name, 'string')
      assert.ok(Object.hasOwn(schema.properties, name))
    }
  }
  for (const child of Object.values(schema.properties ?? {})) validateShape(child)
  if (schema.items) validateShape(schema.items)
}

for (const withOrchestration of [false, true]) {
  test('every registered Steward tool forwards a JSON Schema object (orchestration: ' + withOrchestration + ')', () => {
    const { definitions, tracked, options, dispose, unregistered } = registerTools(withOrchestration)
    assert.equal(definitions.size, withOrchestration ? 17 : 16)
    for (const {function: {name, description, parameters}} of providerTools(definitions)) {
      assert.match(name, /^steward_/)
      assert.ok(description)
      assert.equal(parameters.type, 'object', name)
      assert.ok(parameters.properties && !Array.isArray(parameters.properties), name)
      validateShape(parameters)
      assert.equal(options.get(name).when({agent: {id: 'owner'}}), true)
      assert.equal(options.get(name).when({agent: {id: 'other'}}), false)
      if (withOrchestration) assert.equal(tracked.get(name), definitions.get(name))
    }
    dispose()
    assert.deepEqual(unregistered.sort(), [...definitions.keys()].sort())
  })
}

test('optional, required, enum and nested array fields survive provider serialization', async () => {
  const { definitions } = registerTools(true)
  const byName = Object.fromEntries(providerTools(definitions).map(({function: d}) => [d.name, d.parameters]))
  assert.deepEqual(byName.steward_overview.properties.only.enum, ['all', 'attention'])
  assert.equal(byName.steward_overview.required, undefined)
  assert.deepEqual(byName.steward_create_session.required, ['cwd', 'title'])
  assert.deepEqual(byName.steward_orchestrate.required, ['action'])
  const answer = byName.steward_answer
  assert.deepEqual(answer.required, ['session', 'callId', 'answers'])
  const item = answer.properties.answers.items
  assert.equal(item.additionalProperties, false)
  assert.deepEqual(item.required, ['id'])
  assert.equal(item.properties.id.required, undefined)
  assert.deepEqual(item.properties.selected.items, {type: 'string'})
  assert.equal((await definitions.get('steward_overview').execute({only: 'attention'})).count, 0)
})
