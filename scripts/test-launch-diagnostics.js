const test = require('node:test')
const assert = require('node:assert/strict')
const { analyzeQuickLaunchFailure } = require('../dist/shared/launchDiagnostics.js')

const codes = (input) => analyzeQuickLaunchFailure(input)?.findings.map((finding) => finding.code) ?? null

test('names the cause and quotes the line', () => {
  const vulkan = analyzeQuickLaunchFailure({
    durationMs: 2200,
    exitCode: 1,
    output: 'first line\nerr: Failed to create Vulkan instance: VK_ERROR_INCOMPATIBLE_DRIVER\nlast line'
  })
  assert.equal(vulkan.primaryCode, 'vulkan-driver')
  assert.equal(vulkan.findings[0].evidence, 'err: Failed to create Vulkan instance: VK_ERROR_INCOMPATIBLE_DRIVER')
})

test('reads past the long path Wine puts in a missing DLL message', () => {
  const runtime = analyzeQuickLaunchFailure({
    durationMs: 3100,
    exitCode: 53,
    output: `0024:err:module:import_dll Library MSVCP140_1.dll (which is needed by L"Z:\\\\${'games\\\\'.repeat(25)}game.exe") not found`
  })
  assert.equal(runtime.primaryCode, 'visual-c-runtime')
  assert.ok(runtime.findings.some((finding) => finding.code === 'missing-library'))
})

test('an error exit without a known cause is still reported', () => {
  assert.deepEqual(codes({ durationMs: 9000, exitCode: 2, output: '' }), ['early-exit'])
  assert.deepEqual(codes({ durationMs: 9000, exitCode: null, signal: 'SIGSEGV', output: '' }), ['early-exit'])
})

test('intentional exits, hand-offs and real sessions are not failures', () => {
  assert.equal(codes({ durationMs: 2000, exitCode: 1, stoppedByUser: true }), null)
  assert.equal(codes({ durationMs: 2000, exitCode: 1, handedOff: true }), null)
  assert.equal(codes({ durationMs: 45_000, exitCode: 1 }), null)
})

test('a clean exit needs more than a suspicious log line', () => {
  const clean = { durationMs: 25_000, exitCode: 0 }
  assert.equal(codes({ ...clean, output: '' }), null)
  assert.equal(codes({ ...clean, output: 'err:module:import_dll Library optional.dll not found' }), null)
  assert.equal(codes({ ...clean, output: 'open /dev/uinput: Permission denied' }), null)
  assert.deepEqual(codes({ ...clean, output: 'VK_ERROR_INCOMPATIBLE_DRIVER' }), ['vulkan-driver'])
})

test('a clean exit right away is a failure only when no hand-off is possible', () => {
  assert.equal(codes({ durationMs: 2000, exitCode: 0, output: '' }), null)
  assert.deepEqual(codes({ durationMs: 2000, exitCode: 0, output: '', handoffRuledOut: true }), ['early-exit'])
  assert.equal(codes({ durationMs: 9000, exitCode: 0, output: '', handoffRuledOut: true }), null)
})

test('known noise is not evidence', () => {
  const noise = [
    "ERROR: ld.so: object '/steam/gameoverlayrenderer.so' from LD_PRELOAD cannot be preloaded (wrong ELF class: ELFCLASS32): ignored.",
    'setpriority: Permission denied',
    '123.4:0020:0024:warn:module:load_dll Failed to load module L"foo.dll"; status=c0000135',
    '123.4:0020:0024:fixme:ntdll:NtQuerySystemInformation library not found'
  ]
  for (const output of noise) assert.deepEqual(codes({ durationMs: 2200, exitCode: 1, output }), ['early-exit'], output)
})

test('a host name ending in .net is not the .NET runtime', () => {
  assert.deepEqual(codes({ durationMs: 2200, exitCode: 1, output: 'lookup api.example.net: login required' }), ['early-exit'])
  assert.deepEqual(codes({ durationMs: 2200, exitCode: 1, output: 'You must install .NET to run this application.' }), ['dotnet-runtime'])
})
