const assert = require('node:assert/strict')
const { mapSteamCompatibilityReport } = require('../dist/main/store/steamCompatibility.js')

const report = mapSteamCompatibilityReport({
  success: 1,
  results: {
    appid: 620,
    resolved_category: 3,
    resolved_items: [
      { display_type: 4, loc_token: '#SteamDeckVerified_TestResult_DefaultConfigurationIsPerformant' }
    ],
    steamos_resolved_category: 2,
    steamos_resolved_items: [
      { display_type: 3, loc_token: '#SteamOS_TestResult_GameStartupFunctional' }
    ]
  }
})

assert.equal(report.source, 'valve')
assert.equal(report.deck.category, 'verified')
assert.equal(report.deck.categoryCode, 3)
assert.equal(report.deck.items[0].displayType, 4)
assert.equal(report.steamOs.category, 'playable')
assert.equal(report.steamOs.items[0].token, '#SteamOS_TestResult_GameStartupFunctional')

const unknown = mapSteamCompatibilityReport({
  success: 1,
  results: { resolved_category: 0, steam_os_resolved_category: 0, steam_os_resolved_items: [] }
})
assert.equal(unknown.deck.category, 'unknown')
assert.equal(unknown.steamOs.category, 'unknown')

assert.equal(mapSteamCompatibilityReport({ success: 0 }), undefined)
assert.equal(mapSteamCompatibilityReport({ success: 1, results: {} }), undefined)

console.log('Steam compatibility report tests passed')
