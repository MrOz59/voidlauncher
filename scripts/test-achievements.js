#!/usr/bin/env node
const assert = require('node:assert/strict')
const { test, after } = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'void-achievements-'))
const originalLoad = Module._load
const originalFetch = global.fetch
let language = 'en'
let apiKey = ''
let schema, appIds
try {
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return { app: { getPath: () => userData } }
    if (request === '../db') return { getSetting: key => key === 'steam_web_api_key' ? apiKey : '' }
    if (request === '../i18nMain') return { getUiLanguage: () => language }
    return originalLoad.call(this, request, parent, isMain)
  }
  schema = require('../dist/main/achievements/schema.js')
  appIds = require('../dist/main/achievements/steamAppId.js')
} finally {
  Module._load = originalLoad
}
after(() => {
  global.fetch = originalFetch
  fs.rmSync(userData, { recursive: true, force: true })
})

const structured = { response: { achievements: [
  { internal_name: 'ACH_A', localized_name: 'First', localized_desc: 'Description', icon: 'a'.repeat(40) + '.jpg', hidden: false, player_percent_unlocked: '12.5' },
  { internal_name: 'ACH_B', localized_name: 'Secret', hidden: true, player_percent_unlocked: '0' },
  { internal_name: 'ACH_A', localized_name: 'Duplicate' },
  { localized_name: 'Missing ID' }
] } }
const globalStats = { achievementpercentages: { achievements: [
  { name: 'ACH_B', percent: 0 }, { name: 'ACH_A', percent: 12.5 }
] } }
const json = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })

test('structured schema preserves internal IDs, hidden flags, zero rarity and icons', () => {
  const result = schema.parsePlayerServiceSchema('620', structured)
  assert.deepEqual(result.map(x => x.id), ['ACH_A', 'ACH_B'])
  assert.equal(result[0].name, 'First')
  assert.equal(result[0].percent, 12.5)
  assert.equal(result[0].hidden, false)
  assert.ok(result[0].iconUrl.endsWith('a'.repeat(40) + '.jpg'))
  assert.equal(result[1].hidden, true)
  assert.equal(result[1].percent, 0)
  assert.equal(schema.parsePlayerServiceSchema('620', { response: {} }).length, 0)
})

test('Player Service icons support named files and extensionless hashes', () => {
  const hash = 'b'.repeat(40)
  const icons = ['SURVIVE_CONTAINER_RIDE.jpg', 'Chapter 1.png', hash, '../other.jpg']
  const achievements = icons.map((icon, i) => ({ internal_name: String(i), icon }))
  const items = schema.parsePlayerServiceSchema('620', { response: { achievements } })
  const base = 'https://shared.fastly.steamstatic.com/community_assets/images/apps/620/'
  assert.deepEqual(items.map(item => item.iconUrl), [
    base + 'SURVIVE_CONTAINER_RIDE.jpg', base + 'Chapter%201.png', base + hash + '.jpg', undefined
  ])
})

test('legacy parser does not pair different achievement orders or invent IDs', () => {
  const html = '<div class="achieveRow" data-achievement-id="ACH_B"><h3>Second</h3><h5>Correct B</h5></div>' +
    '<div class="achieveRow"><h3>Unrelated title</h3><h5>Wrong A</h5></div>' +
    '<div class="achieveRow" data-achievement-id="ACH_A"><h3>First</h3><h5>Correct A</h5></div>'
  const result = schema.mergeLegacyCommunitySchema(html, [{ name: 'ACH_A', percent: 10 }, { name: 'ACH_B', percent: 20 }])
  assert.equal(result.length, 2)
  assert.equal(result.find(x => x.id === 'ACH_A').description, 'Correct A')
  assert.equal(result.find(x => x.id === 'ACH_B').description, 'Correct B')
  assert.deepEqual(schema.mergeLegacyCommunitySchema(html, []).map(x => x.id), [])
})

test('parallel loads share the same network request and a failed refresh preserves good cache', async () => {
  let requests = 0
  global.fetch = async url => {
    requests++
    if (String(url).includes('GetGameAchievements')) return json(structured)
    if (String(url).includes('GetGlobalAchievementPercentages')) return json(globalStats)
    throw new Error('Unexpected URL')
  }
  const [first, second] = await Promise.all([schema.getAchievementSchema('620'), schema.getAchievementSchema('620')])
  assert.deepEqual(first, second)
  assert.equal(first.length, 2)
  assert.equal(requests, 2)
  assert.equal(schema.isDegradedAchievementSchema(first), false)
  const file = path.join(userData, 'achievement-schemas', '620-english.json')
  const before = fs.readFileSync(file, 'utf8')
  assert.deepEqual(await schema.getAchievementSchema('620'), first)
  assert.equal(requests, 2)
  global.fetch = async () => new Response('', { status: 403 })
  const stale = await schema.getAchievementSchema('620', { forceRefresh: true })
  assert.deepEqual(stale, first)
  assert.equal(schema.isDegradedAchievementSchema(stale), true)
  assert.equal(fs.readFileSync(file, 'utf8'), before)
})

test('localized Web API schema uses English fallback and fetches rarity once', async t => {
  apiKey = 'test-key'
  language = 'pt-BR'
  t.after(() => { apiKey = ''; language = 'en' })
  const requests = []
  global.fetch = async input => {
    const url = new URL(input)
    requests.push(url.pathname)
    if (url.pathname.includes('GetGlobalAchievementPercentages')) return json(globalStats)
    const achievements = url.searchParams.get('l') === 'brazilian'
      ? [{ name: 'ACH_A', displayName: 'Primeira', hidden: 0 }]
      : [{ name: 'ACH_A', displayName: 'First', description: 'English description', hidden: 1 },
         { name: 'ACH_B', displayName: 'Secret', hidden: 1 }]
    return json({ game: { availableGameStats: { achievements } } })
  }
  const items = await schema.getAchievementSchema('622')
  assert.deepEqual(items, [
    { id: 'ACH_A', name: 'Primeira', description: 'English description', hidden: false, percent: 12.5 },
    { id: 'ACH_B', name: 'Secret', hidden: true, percent: 0 }
  ])
  assert.deepEqual(await schema.getAchievementSchema('622'), items)
  assert.equal(requests.length, 3)
  assert.equal(requests.filter(url => url.includes('GetGlobalAchievementPercentages')).length, 1)
})

test('global fallback keeps real IDs without caching a degraded result', async () => {
  global.fetch = async url => {
    if (String(url).includes('GetGlobalAchievementPercentages')) return json(globalStats)
    return new Response('', { status: 403 })
  }
  const fallback = await schema.getAchievementSchema('621')
  assert.deepEqual(fallback.map(x => x.id), ['ACH_B', 'ACH_A'])
  assert.equal(schema.isDegradedAchievementSchema(fallback), true)
  assert.equal(fs.existsSync(path.join(userData, 'achievement-schemas', '621-english.json')), false)
})

test('title lookup strips site suffixes, coalesces requests, and can retry negative cache', async () => {
  let calls = 0
  global.fetch = async url => {
    calls++
    assert.equal(new URL(url).searchParams.get('term'), 'Portal 2')
    return json({ items: [{ id: 620, name: 'Portal 2', type: 'app' }] })
  }
  const options = { gameUrl: 'https://example.test/portal', title: 'Portal 2 по сети' }
  assert.deepEqual(await Promise.all([appIds.resolveSteamAppIdByTitle(options), appIds.resolveSteamAppIdByTitle(options)]), ['620', '620'])
  assert.equal(calls, 1)
  const missing = { gameUrl: 'https://example.test/other', title: 'Another Game' }
  global.fetch = async () => json({ items: [] })
  assert.equal(await appIds.resolveSteamAppIdByTitle(missing), null)
  global.fetch = async () => json({ items: [{ id: '12345', name: 'Another Game', type: 'app' }] })
  assert.equal(await appIds.resolveSteamAppIdByTitle(missing), null)
  assert.equal(await appIds.resolveSteamAppIdByTitle({ ...missing, forceRefresh: true }), '12345')
})

test('transient lookup failure does not persist a false negative', async () => {
  const options = { gameUrl: 'https://example.test/network', title: 'Network Test' }
  global.fetch = async () => new Response('', { status: 429 })
  assert.equal(await appIds.resolveSteamAppIdByTitle(options), null)
  global.fetch = async () => json({ items: [{ id: 54321, name: 'Network Test', type: 'app' }] })
  assert.equal(await appIds.resolveSteamAppIdByTitle(options), '54321')
})
