import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AcpEngine, modelsFromProbe } from '../src/host/local-agents/acp.js'

const ROUTE = 'local-acp-groupedfake'

const modelValue = (provider, model) => JSON.stringify([provider, model])

// The shape `dsh acp` publishes: one group per provider, models as its leaves.
const groupedModelOption = (currentValue) => ({
  id: 'model',
  category: 'model',
  name: 'Model',
  type: 'select',
  currentValue,
  options: [
    {
      group: 'deepseek',
      name: 'DeepSeek Account',
      options: [{ value: modelValue('deepseek', 'deepseek-chat'), name: 'deepseek-chat' }],
    },
    {
      group: 'new',
      name: 'new_api',
      options: [
        { value: modelValue('new', 'gpt-6.2-sol'), name: 'gpt-6.2-sol' },
        { value: modelValue('new', 'gpt-5'), name: 'gpt-5' },
      ],
    },
    { group: 'teams', name: 'AgentTeams Flash (High)', options: [] },
  ],
})

const flatModelOption = (currentValue, options) => ({
  id: 'model', category: 'model', name: 'Model', currentValue, options,
})

const thoughtOption = (currentValue, options) => ({
  id: 'thought_level', category: 'thought_level', name: 'Thinking Level', currentValue, options,
})

const modeOption = { id: 'mode', category: 'mode', name: 'Mode', currentValue: 'build', options: [{ value: 'build', name: 'build' }] }

test('grouped model options flatten to their leaves and never list a group as a model', () => {
  const models = modelsFromProbe({
    configOptions: [groupedModelOption(modelValue('new', 'gpt-6.2-sol')), modeOption],
  })
  assert.deepEqual(models.map(model => model.id), [
    modelValue('deepseek', 'deepseek-chat'),
    modelValue('new', 'gpt-6.2-sol'),
    modelValue('new', 'gpt-5'),
  ])
  assert.deepEqual(models.map(model => model.name), [
    'DeepSeek Account · deepseek-chat',
    'new_api · gpt-6.2-sol',
    'new_api · gpt-5',
  ])
  assert.equal(models.some(model => ['deepseek', 'new', 'teams', 'new_api', 'AgentTeams Flash (High)'].includes(model.id)), false)
})

test('a flat model select keeps its ids and names unchanged', () => {
  const models = modelsFromProbe({
    configOptions: [flatModelOption('a', [{ value: 'a', name: 'Model A' }, { value: 'b', name: 'Model B' }]), modeOption],
  })
  assert.deepEqual(models, [{ id: 'a', name: 'Model A' }, { id: 'b', name: 'Model B' }])
})

test('nested groups keep every level in the label and only the leaf as the id', () => {
  const models = modelsFromProbe({
    configOptions: [{
      id: 'model', category: 'model', name: 'Model', currentValue: 'leaf',
      options: [{
        group: 'outer', name: 'Outer', options: [{
          group: 'inner', name: 'Inner', options: [{ value: 'leaf', name: 'Leaf' }],
        }],
      }],
    }, modeOption],
  })
  assert.deepEqual(models, [{ id: 'leaf', name: 'Outer · Inner · Leaf' }])
})

test('probeThoughtOptions switches only leaf model values, never a group name', async (t) => {
  const engine = new AcpEngine(ROUTE, { name: 'Grouped Fake', kind: 'acp', command: 'x', args: [] }, { findExecutable: path => path })
  t.after(() => engine.close())
  const calls = []
  const peer = {
    async request(method, params) {
      assert.equal(method, 'session/set_config_option')
      calls.push(params.value)
      return { configOptions: [groupedModelOption(params.value), thoughtOption('high', [{ value: 'high', name: 'High' }]), modeOption] }
    },
  }
  engine.peer = peer
  const reply = {
    sessionId: 'grouped-thought',
    configOptions: [groupedModelOption(modelValue('new', 'gpt-6.2-sol')), thoughtOption('low', [{ value: 'low', name: 'Low' }]), modeOption],
  }
  const thoughtOptions = await engine.probeThoughtOptions(peer, reply, {})
  assert.deepEqual(calls, [modelValue('deepseek', 'deepseek-chat'), modelValue('new', 'gpt-5')])
  assert.deepEqual([...thoughtOptions.keys()], [
    modelValue('new', 'gpt-6.2-sol'),
    modelValue('deepseek', 'deepseek-chat'),
    modelValue('new', 'gpt-5'),
  ])
  assert.deepEqual(thoughtOptions.get(modelValue('new', 'gpt-5')).map(entry => entry.value), ['high'])
})

test('probeModelEffortEvidence walks leaves of a grouped select and pins efforts on them', async (t) => {
  const engine = new AcpEngine(ROUTE, { name: 'Grouped Fake', kind: 'acp', command: 'x', args: [] }, { findExecutable: path => path })
  t.after(() => engine.close())
  const calls = []
  const peer = {
    async request(method, params) {
      assert.equal(method, 'session/set_config_option')
      calls.push(params.value)
      const efforts = params.value === modelValue('new', 'gpt-5')
        ? [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }]
        : [{ value: 'low', name: 'Low' }]
      return { configOptions: [groupedModelOption(params.value), thoughtOption('low', efforts), modeOption] }
    },
  }
  engine.peer = peer
  const reply = {
    sessionId: 'grouped-effort',
    configOptions: [groupedModelOption(modelValue('new', 'gpt-6.2-sol')), thoughtOption('low', [{ value: 'low', name: 'Low' }]), modeOption],
  }
  const enriched = await engine.probeModelEffortEvidence(peer, reply)
  assert.deepEqual(calls, [modelValue('deepseek', 'deepseek-chat'), modelValue('new', 'gpt-5')])
  const models = modelsFromProbe({ configOptions: enriched.configOptions, models: enriched.models })
  const byId = Object.fromEntries(models.map(model => [model.id, model]))
  assert.deepEqual(byId[modelValue('new', 'gpt-6.2-sol')]?.reasoning?.efforts?.map(effort => effort.id), ['low'])
  assert.deepEqual(byId[modelValue('new', 'gpt-5')]?.reasoning?.efforts?.map(effort => effort.id), ['low', 'high'])
  assert.equal(models.some(model => model.id === 'new' || model.name === 'new_api'), false)
})

test('a grouped thought_level select contributes leaf efforts, not group labels', () => {
  const models = modelsFromProbe({
    configOptions: [
      flatModelOption('m', [{ value: 'm', name: 'M' }]),
      {
        id: 'thought_level', category: 'thought_level', name: 'Thinking Level', currentValue: 'low',
        options: [{
          group: 'tiers', name: 'Tiers', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
        }],
      },
      modeOption,
    ],
  })
  assert.deepEqual(models, [{
    id: 'm',
    name: 'M',
    reasoning: { efforts: [{ id: 'low', name: 'Tiers · Low' }, { id: 'high', name: 'Tiers · High' }] },
  }])
})
