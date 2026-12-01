const test = require('node:test')
const assert = require('node:assert/strict')
const { PlaySessions, PLAY_TICK_MS } = require('../dist/main/playSessions.js')
const { parseLaunchGameUrl, setPendingLaunch, takePendingLaunch } = require('../dist/main/launchRequests.js')
const { buildDesktopEntry, desktopEntryValue, desktopExecArgument } = require('../dist/main/utils/desktopEntry.js')
const { RateLimiter, normalizeLimitKbps } = require('../dist/main/bandwidth.js')
const { SpaceLedger } = require('../dist/main/diskSpace.js')

const GAME = 'https://online-fix.me/games/1-a.html'
const MINUTE = 60_000

function playSessions() {
  const state = { now: 0, saved: 0, calls: 0, running: new Set([GAME]) }
  const sessions = new PlaySessions({
    addMinutes: (_url, minutes) => { state.saved += minutes; state.calls++ },
    isRunning: (url) => state.running.has(url),
    now: () => state.now
  })
  return { state, sessions }
}

test('play time counts whole minutes and loses none between ticks', () => {
  const { state, sessions } = playSessions()
  sessions.start(GAME)
  assert.equal(state.calls, 1, 'opening the game records when it was last played')
  for (let i = 0; i < 10; i++) {
    state.now += 50_000
    sessions.tick()
  }
  assert.equal(state.saved, 8, '500 seconds')
  state.now += 45_000
  sessions.end(GAME)
  assert.equal(state.saved, 9, '545 seconds')
  sessions.end(GAME)
  assert.equal(state.saved, 9, 'a second notice of the same exit changes nothing')
})

test('a crash on startup is not a minute of play', () => {
  const { state, sessions } = playSessions()
  sessions.start(GAME)
  state.now += 20_000
  sessions.end(GAME)
  assert.equal(state.saved, 0)
})

test('time spent suspended is not play', () => {
  const { state, sessions } = playSessions()
  sessions.start(GAME)
  state.now += 10 * MINUTE
  sessions.tick()
  assert.ok(state.saved <= PLAY_TICK_MS / MINUTE)
})

test('play time survives the launcher closing, and a lost process stops the clock', () => {
  const { state, sessions } = playSessions()
  sessions.start(GAME)
  state.now += 90_000
  sessions.flush()
  assert.equal(state.saved, 1)

  state.running.delete(GAME)
  state.now += 60_000
  sessions.tick()
  state.running.add(GAME)
  state.now += 60_000
  sessions.tick()
  assert.equal(state.saved, 1)
})

test('launch requests are read from either form and handed over once', () => {
  assert.equal(parseLaunchGameUrl(['app', '--launch-game-url', GAME]), GAME)
  assert.equal(parseLaunchGameUrl(['app', `--launch-game-url=${GAME}`, '--other']), GAME)
  for (const argv of [['app'], ['app', '--launch-game-url'], ['app', '--launch-game-url', '--no-sandbox'], ['app', '--launch-game-url', 'file:///etc/passwd'], null]) {
    assert.equal(parseLaunchGameUrl(argv), null)
  }
  setPendingLaunch(GAME)
  assert.equal(takePendingLaunch(), GAME)
  assert.equal(takePendingLaunch(), null)
})

test('desktop entries survive awkward values', () => {
  assert.equal(desktopExecArgument('/opt/Void Launcher/app'), '"/opt/Void Launcher/app"')
  assert.equal(desktopExecArgument('https://x.test/a%20b'), '"https://x.test/a%%20b"', 'a lone % is a field code')
  assert.equal(desktopExecArgument('a"b$c`d\\e'), '"a\\\\"b\\\\$c\\\\`d\\\\\\\\e"')

  const entry = buildDesktopEntry({ name: 'Two\nLines \\ Game', exec: ['/a b', '--x'], icon: '/i.png', hidden: true, extra: { 'X-Mark': 'true' } })
  assert.equal(desktopEntryValue(entry, 'Name'), 'Two Lines \\\\ Game')
  assert.equal(desktopEntryValue(entry, 'Exec'), '"/a b" "--x"')
  assert.equal(desktopEntryValue(entry, 'NoDisplay'), 'true')
  assert.equal(desktopEntryValue(entry, 'X-Mark'), 'true')
  assert.equal(desktopEntryValue(buildDesktopEntry({ name: 'x', exec: ['x'], icon: 'x' }), 'NoDisplay'), null)
})

test('speed limits are clamped to something that still transfers', () => {
  assert.deepEqual([0, -5, '', null, 'abc', 10, 2048, '512.4', 1e12].map(normalizeLimitKbps), [0, 0, 0, 0, 0, 64, 2048, 512, 1_000_000])
})

test('the limiter spaces transfers out, and shares one limit between them', () => {
  let now = 0
  const limiter = new RateLimiter(() => now)
  assert.equal(limiter.reserve(1e9), 0, 'no limit by default')
  limiter.setLimitKbps(1024)
  assert.equal(limiter.reserve(1024 * 1024), 1000)
  assert.equal(limiter.reserve(1024 * 1024), 2000, 'a parallel transfer waits its turn')
  now = 10_000
  assert.equal(limiter.reserve(1024 * 1024), 1000, 'idle time is not saved up')
  limiter.setLimitKbps(0)
  assert.equal(limiter.reserve(1e9), 0)
})

test('a limited stream delivers everything, slowly', async () => {
  const limiter = new RateLimiter()
  limiter.setLimitKbps(256)
  const stream = limiter.stream()
  let received = 0
  stream.on('data', (chunk) => { received += chunk.length })
  const started = Date.now()
  for (let i = 0; i < 4; i++) stream.write(Buffer.alloc(16 * 1024))
  stream.end()
  await new Promise((resolve) => stream.on('end', resolve))
  assert.equal(received, 64 * 1024)
  assert.ok(Date.now() - started >= 200, `${Date.now() - started} ms for 64 KB at 256 KB/s`)
})

const GB = 1024 ** 3
const ledger = (free) => new SpaceLedger((target) => free[target[1]] * GB, (target) => target[1])
const need = (download, downloadGb, extract, extractGb) => ({
  download: { path: download, bytes: downloadGb * GB },
  extract: { path: extract, bytes: extractGb * GB }
})

test('disk space: both stages, on one drive or two', () => {
  const one = ledger({ a: 100 })
  one.update('x', need('/a', 40, '/a', 40))
  assert.equal(one.shortage('x'), null)
  one.update('x', need('/a', 60, '/a', 60))
  assert.deepEqual(one.shortage('x'), { stage: 'extract', path: '/a', requiredBytes: 120 * GB, freeBytes: 100 * GB })
  one.update('x', need('/a', 120, '/a', 120))
  assert.equal(one.shortage('x').stage, 'download')
  one.update('x', need('/a', 60, '/a', 0))
  assert.equal(one.shortage('x'), null, 'nothing to unpack')

  const two = ledger({ a: 70, b: 70 })
  two.update('x', need('/a', 60, '/b', 60))
  assert.equal(two.shortage('x'), null, 'each drive only holds its own part')
  two.update('x', need('/a', 60, '/b', 80))
  assert.deepEqual(two.shortage('x'), { stage: 'extract', path: '/b', requiredBytes: 80 * GB, freeBytes: 70 * GB })
})

test('disk space: downloads running together count against each other', () => {
  const shared = ledger({ a: 100, b: 100 })
  shared.update('first', need('/a', 30, '/a', 30))
  shared.update('second', need('/a', 30, '/a', 30))
  assert.equal(shared.shortage('second').freeBytes, 40 * GB)
  shared.update('elsewhere', need('/b', 30, '/b', 30))
  assert.equal(shared.shortage('elsewhere'), null)
  shared.release('first')
  assert.equal(shared.shortage('second'), null)
})

test('disk space: not knowing is never a shortage', () => {
  const unknown = new SpaceLedger(() => null, () => null)
  unknown.update('x', need('/a', 1e6, '/a', 1e6))
  assert.equal(unknown.shortage('x'), null)
  assert.equal(unknown.shortage('never-added'), null)
})

const { parseOptedOut, shortcutsToCreate } = require('../dist/main/shortcutPolicy.js')

test('automatic shortcuts cover installed games the player did not take out', () => {
  const games = ['new', 'removed', 'has', 'gone'].map((url) => ({ url }))
  const pick = (automatic) => shortcutsToCreate(games, {
    automatic,
    optedOut: parseOptedOut('["removed"]'),
    isInstalled: (game) => game.url !== 'gone',
    hasShortcut: (game) => game.url === 'has'
  }).map((game) => game.url)
  assert.deepEqual(pick(true), ['new'])
  assert.deepEqual(pick(false), [])
})

test('a damaged opt-out list is an empty one', () => {
  for (const raw of [null, '', 'not json', '{}', '3']) assert.equal(parseOptedOut(raw).size, 0)
  assert.deepEqual([...parseOptedOut('["a", 1, null, "b"]')], ['a', 'b'])
})
