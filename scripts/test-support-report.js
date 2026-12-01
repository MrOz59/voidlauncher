const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {
  DIAGNOSTIC_PHRASES,
  LOG_HEADINGS,
  buildSupportReport,
  redactSupportText,
  redactSupportValue,
  translateDiagnosticText,
  translateDiagnostics
} = require('../dist/main/supportReport.js')

const context = { homeDir: '/home/alice', userDataDir: '/home/alice/.config/VoidLauncher', tempDir: '/tmp' }
const redact = (text) => redactSupportText(text, context)

test('personal directories, however the path is written', () => {
  assert.equal(redact('/home/alice/.config/VoidLauncher/x'), '[USER_DATA]/x')
  assert.equal(redact('/home/alice/Games'), '[HOME]/Games')
  assert.equal(redact('Z:\\home\\alice\\Games'), 'Z:[HOME]\\Games')
  assert.equal(redact('L"Z:\\\\home\\\\alice\\\\Games\\\\x.exe"'), 'L"Z:[HOME]\\\\Games\\\\x.exe"')
  assert.equal(redact('/var/home/alice/Games'), '/var/home/[USER]/Games')
  assert.equal(redact('\\??\\unix\\home\\alice\\x'), '\\??\\unix\\home\\[USER]\\x')
  assert.equal(redact('/home/bob/x'), '/home/[USER]/x')
  assert.equal(redact('/home/alicefriend/x'), '/home/[USER]/x')
  assert.equal(redact('C:\\Users\\Bob Smith\\Games'), 'C:\\Users\\[USER]\\Games')
  assert.equal(redact('L"C:\\\\Users\\\\Bob\\\\x"'), 'L"C:\\\\Users\\\\[USER]\\\\x"')
  assert.equal(redact('/run/media/alice/Disk/Games'), '/run/media/[USER]/Disk/Games')
  assert.equal(redact('Z:\\run\\media\\alice\\Disk'), 'Z:\\run\\media\\[USER]\\Disk')
  assert.equal(redact('/tmp/x'), '[TEMP]/x')
  assert.equal(redact('/var/tmp/x'), '/var/tmp/x')

  const windows = { homeDir: 'C:\\Users\\Ann Lee' }
  assert.equal(redactSupportText('c:/users/ann lee/Games', windows), '[HOME]/Games')
})

test('paths that identify nobody survive', () => {
  for (const text of ['C:\\users\\steamuser\\AppData', '/game/media/textures/a.dds', '/usr/lib/libvulkan.so.1']) {
    assert.equal(redact(text), text)
  }
})

test('credentials', () => {
  const secrets = [
    'token=hunter2', 'accessToken: hunter2', 'client_secret=hunter2', '{"password": "hunter2"}', "password='hunter2 x'",
    'Authorization: Basic hunter2', 'Authorization:Bearer hunter2', 'Cookie: a=1; b=hunter2',
    '--password hunter2', '+password hunter2', '-authToken=hunter2', '--token=hunter2',
    'https://user:hunter2@example.test/', 'https://example.test/?token=hunter2&x=1', 'magnet:?xt=urn:btih:hunter2'
  ]
  for (const text of secrets) {
    assert.doesNotMatch(redact(text), /hunter2/, text)
    assert.match(redact(text), /\[CLASSIFIED\]/, text)
  }
  assert.match(redact('https://example.test/?token=hunter2&x=1'), /&x=1$/)
})

test('network addresses and identities', () => {
  const private_ = [
    '203.0.113.8:7777', '[2001:db8::1]:443', 'fe80::a00:27ff:fe4e:66a1%wlan0', '2001:db8:1:2:3:4:5:6', '::1',
    '00:11:22:33:44:55', 'alice@example.test', '76561198012345678', '[U:1:52079950]'
  ]
  for (const text of private_) assert.equal(redact(`x ${text} y`), 'x [CLASSIFIED] y', text)
  assert.equal(redact('/Steam/userdata/52079950/480'), '/Steam/userdata/[CLASSIFIED]/480')
  for (const text of ['USER=alicename', 'username: alicename', 'LOGNAME=alicename', 'HOSTNAME=alicename']) {
    assert.doesNotMatch(redact(text), /alicename/, text)
  }
})

test('the arguments multiplayer fixes fill in', () => {
  const args = redact('-peerIp 10.0.0.2 -peerId NAME:connectIP:127.0.0.1 -userId 4242 -username NAME -windowed')
  assert.doesNotMatch(args, /NAME|4242|10\.0\.0\.2/)
  assert.match(args, /-windowed$/)
})

test('what helps a diagnosis is left alone', () => {
  for (const text of [
    '-host -windowed', '--renderer vulkan -dx11', '-skip intro', '0024:err:user:create_window failed',
    '1234.567:0020:0024:trace:loaddll:build_module Loaded', '12:34:56', 'DXVK: v2.4.1', 'DxvkAdapter::create failed'
  ]) assert.equal(redact(text), text)
})

test('objects drop secret keys and keep the rest', () => {
  const value = redactSupportValue({
    accessToken: 'very-secret',
    launchArgs: '--renderer vulkan --connect 203.0.113.42:27015 -windowed',
    nested: [{ path: '/home/alice/Games/game.exe', ok: true, count: 3, none: null }]
  }, context)
  assert.deepEqual(value, {
    accessToken: '[CLASSIFIED]',
    launchArgs: '--renderer vulkan --connect [CLASSIFIED] -windowed',
    nested: [{ path: '[HOME]/Games/game.exe', ok: true, count: 3, none: null }]
  })
})

test('diagnostics prose is translated, user data is not', () => {
  assert.equal(
    translateDiagnosticText('sessão wayland / Wayland wayland-0 / X11 :1; Sessão Wayland detectada; overlays podem depender de Vulkan layer e compositor.'),
    'session wayland / Wayland wayland-0 / X11 :1; Wayland session detected; overlays may depend on the Vulkan layer and compositor.'
  )
  const translated = translateDiagnostics({
    game: { title: 'Sessão gráfica' },
    protonOptions: { launchArgs: '--label "Executável"' },
    checks: [{ label: 'Sessão gráfica', detail: 'sessão x11' }]
  })
  assert.equal(translated.game.title, 'Sessão gráfica')
  assert.equal(translated.protonOptions.launchArgs, '--label "Executável"')
  assert.deepEqual(translated.checks[0], { label: 'Display session', detail: 'session x11' })
})

test('every phrase to translate still exists where it is written', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'src', 'main', file), 'utf8')
  const sources = [
    'ipc/gameHandlers.ts', 'ipc/launchHandlers.ts', 'utils/overlayCompatibility.ts', 'utils/textUtils.ts'
  ].map(read).join('\n')
  const missing = [...LOG_HEADINGS, ...DIAGNOSTIC_PHRASES].map(([source]) => source).filter((source) => !sources.includes(source))
  assert.deepEqual(missing, [])
})

test('the report as a whole', () => {
  const report = buildSupportReport({
    generatedAt: new Date(0),
    launcher: { version: '1.0.0' },
    system: { platform: 'linux', architecture: 'x64', release: '7', hardware: null },
    diagnostics: { checks: [{ label: 'Executável', detail: '/home/alice/Games/game.exe' }] },
    lastLaunchFailure: {
      capturedAt: 0,
      analysis: {
        quickFailure: true, durationMs: 10, exitCode: 1, signal: null, primaryCode: 'missing-library', analyzedAt: 0,
        findings: [{ code: 'missing-library', severity: 'error', evidence: 'Z:\\home\\alice\\x.dll not found' }]
      },
      logPath: '/home/alice/steam-480.log',
      logText: '=== Launcher stdout/stderr: recente ===\nnenhum Executável'
    }
  }, context)
  assert.equal(report.schemaVersion, 1)
  assert.equal(report.diagnostics.checks[0].label, 'Executable')
  // What the game printed stays as it printed it.
  assert.equal(report.lastLaunchFailure.log, '=== Launcher stdout/stderr: recent output ===\nnenhum Executável')
  assert.doesNotMatch(JSON.stringify(report), /alice/)
})
