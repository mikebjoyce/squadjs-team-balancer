import TeamBalancer from '../plugins/team-balancer.js';
import SwapExecutor from '../utils/tb-swap-executor.js';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Logger from '../../core/logger.js'; // The plugin uses this, so we need a mock.

// Suppress logger output for cleaner test results
Logger.verbose = (module, level, message) => {
  if (level === 1) console.error(`[${module}] ERROR: ${message}`);
};

console.log('🧪 Initializing Plugin Logic Test Harness...');

// 1. Environment Initialization (The "Harness")
const capturedBroadcasts = [];
const mockServer = {
  rcon: {
    broadcast: async (msg) => {
      capturedBroadcasts.push(msg);
    },
    execute: async (cmd) => {},
    warn: async (steamID, msg) => {},
    switchTeam: async (rconIdentifier, teamID) => {
      // Actually mutate the mock player so SwapExecutor's verification step sees the move succeed.
      const player = mockServer.players.find(
        (p) => p.steamID === rconIdentifier || p.name === rconIdentifier || p.eosID === rconIdentifier
      );
      if (player) player.teamID = Number(teamID);
    },
  },
  players: [], // empty for logic tests
  squads: [], // empty for logic tests
  currentLayer: null,
  // Mock listener methods to prevent errors
  removeListener: () => {},
  on: () => {},
  listenerCount: () => 0,
  emit: () => {}, // executeScramble() emits TEAM_BALANCER_SCRAMBLE_EXECUTED
  updatePlayerList: async () => {}, // SwapExecutor refreshes the player list to verify moves
};

const mockDbState = {
  winStreakTeam: null,
  winStreakCount: 0,
  consecutiveWinsTeam: null,
  consecutiveWinsCount: 0,
  manuallyDisabled: false,
  lastSyncTimestamp: Date.now(),
  lastScrambleTime: null,
  scrambleOnRoundEndBy: null,
};

const mockModel = {
  sync: async () => {},
  findOrCreate: async () => {
    const instance = {
      ...mockDbState,
      save: async function () {
        mockDbState.winStreakTeam = this.winStreakTeam;
        mockDbState.winStreakCount = this.winStreakCount;
        mockDbState.lastSyncTimestamp = this.lastSyncTimestamp;
        mockDbState.lastScrambleTime = this.lastScrambleTime;
        mockDbState.scrambleOnRoundEndBy = this.scrambleOnRoundEndBy;
        mockDbState.manuallyDisabled = this.manuallyDisabled;
        mockDbState.consecutiveWinsTeam = this.consecutiveWinsTeam;
        mockDbState.consecutiveWinsCount = this.consecutiveWinsCount;
      },
    };
    return [instance, true];
  },
  findByPk: async () => {
    const instance = {
      ...mockDbState,
      save: async function () {
        mockDbState.winStreakTeam = this.winStreakTeam;
        mockDbState.winStreakCount = this.winStreakCount;
        mockDbState.lastSyncTimestamp = this.lastSyncTimestamp;
        mockDbState.lastScrambleTime = this.lastScrambleTime;
        mockDbState.scrambleOnRoundEndBy = this.scrambleOnRoundEndBy;
        mockDbState.manuallyDisabled = this.manuallyDisabled;
        mockDbState.consecutiveWinsTeam = this.consecutiveWinsTeam;
        mockDbState.consecutiveWinsCount = this.consecutiveWinsCount;
      },
    };
    return instance;
  },
};

const mockConnectors = {
  // Mock the database connector to prevent file system access and errors
  sqlite: {
    define: () => mockModel,
    transaction: async (fn) => {
      // Execute the callback immediately with a dummy transaction object
      return fn({
        commit: async () => {},
        rollback: async () => {},
        LOCK: { UPDATE: 'UPDATE' },
      });
    },
    query: async () => [], // tb-database initDB issues PRAGMA journal_mode=WAL etc.
    // Without this, initDB throws ("getDialect is not a function") and falls into its catch, so
    // mount() would only ever restore defaults and no restore-from-DB path would be covered.
    getDialect: () => 'sqlite',
  },
};

const defaultTestOptions = {
  database: 'sqlite',
  enableWinStreakTracking: true,
  maxWinStreak: 2,
  enableSingleRoundScramble: false,
  singleRoundScrambleThreshold: 500,
  minTicketsToCountAsDominantWin: 300,
  invasionAttackTeamThreshold: 300,
  invasionDefenceTeamThreshold: 650,
  scrambleAnnouncementDelay: 10,
  seedScrambleAnnouncementDelay: 5,
  scramblePercentage: 0.5,
  showWinStreakMessages: true,
  debugLogs: false,
  devMode: true, // To simplify command handling if needed
  useGenericTeamNamesInBroadcasts: true, // For predictable broadcast messages
  changeTeamRetryInterval: 150,
  maxScrambleCompletionTime: 5000,
  warnOnSwap: false,
  discordClient: null,
  discordAdminChannelID: null,
  discordReportChannelID: null,
  discordAdminRoleIDs: [],
  scrambleReportPath: '', // no report files from the phases that are not about them
  enableDatabaseLogging: false, // the mock model has no create(); Phase 3.7 stubs insertRoundReport itself
};

// Helper for asserting test conditions
let testCount = 0;
let passCount = 0;
function assert(condition, message) {
  testCount++;
  if (condition) {
    passCount++;
    console.log(`  ✅ PASS: ${message}`);
  } else {
    console.log(`  ❌ FAIL: ${message}`);
  }
}

async function runPluginLogicTests() {
  console.log('\n🚀 Starting Plugin Logic Tests...');

  // Instantiate the plugin with our mock environment
  const tb = new TeamBalancer(mockServer, { ...defaultTestOptions }, mockConnectors);

  // Mock RconMessages and formatMessage as BasePlugin loading is bypassed/incomplete in test harness
  tb.RconMessages = {
    prefix: '[TB]',
    executeScrambleMessage: 'Scrambling teams!',
    executeDryRunMessage: 'Dry run scramble!',
    scrambleCompleteMessage: 'Scramble complete.',
    scrambleFailedMessage: 'Scramble failed.',
    manualScrambleAnnouncement: 'Manual scramble in {delay}s',
    immediateManualScramble: 'Scrambling now!',
    scrambleAnnouncement: 'Scramble in {delay}s after {count} dominant wins',
    singleRoundScramble: 'Single round scramble triggered.',
    matchEndScrambleAnnouncement: 'Match-end scramble in {delay}s',
    seedScrambleAnnouncement: 'Seed scramble in {delay}s',
    draw: 'Round ended in a Draw!',
    system: { trackingEnabled: 'Tracking enabled', trackingDisabled: 'Tracking disabled' },
    dominant: { stomped: 'Stomp', steamrolled: 'Steamrolled', invasionAttackStomp: 'Atk Stomp', invasionDefendStomp: 'Def Stomp' },
    nonDominant: { streakBroken: 'Streak Broken', invasionAttackWin: 'Atk Win', invasionDefendWin: 'Def Win', narrowVictory: 'Narrow', marginalVictory: 'Marginal', tacticalAdvantage: 'Tactical', operationalSuperiority: 'Operational' }
  };
  tb.formatMessage = (msg, params) => {
    if (!msg) return '';
    return Object.entries(params).reduce((acc, [k, v]) => acc.replace(`{${k}}`, v), msg);
  };

  // Manually mount to initialize DB stubs etc.
  await tb.mount();

  // --- Phase 3.1: Layer & Mode Detection ---
  console.log('\n[Phase 3.1: Layer & Mode Detection]');
  // The plugin uses `gameModeCached`. We will set it directly for predictable testing.
  tb.gameModeCached = 'RAAS';
  assert(tb.gameModeCached.includes('RAAS'), 'Game mode is correctly set to Standard (RAAS)');
  tb.gameModeCached = 'Invasion';
  assert(tb.gameModeCached.includes('Invasion'), 'Game mode is correctly set to Invasion');

  // --- Phase 3.2: The "Dominant Win" Matrix ---
  console.log('\n[Phase 3.2: The "Dominant Win" Matrix]');

  // Standard (Threshold 300): Win -> True
  await tb.resetStreak();
  tb.gameModeCached = 'RAAS';
  await tb.onRoundEnded({ winner: { team: 1, tickets: 301 }, loser: { tickets: 0 } });
  assert(tb.winStreakCount === 1, 'Standard Dominant Win (301 tickets) correctly increments streak.');

  // Standard (Threshold 300): Loss -> False
  await tb.resetStreak();
  tb.gameModeCached = 'RAAS';
  await tb.onRoundEnded({ winner: { team: 1, tickets: 150 }, loser: { tickets: 0 } });
  assert(tb.winStreakCount === 0, 'Standard Non-Dominant Win (150 tickets) does NOT increment streak.');

  // Invasion Attacker (Threshold 300): Win -> True
  await tb.resetStreak();
  tb.gameModeCached = 'Invasion';
  await tb.onRoundEnded({ winner: { team: 1, tickets: 350 }, loser: { tickets: 0 } });
  assert(tb.winStreakCount === 1, 'Invasion Attacker Dominant Win (350 tickets) correctly increments streak.');

  // Invasion Defender (Threshold 650): Loss -> False
  await tb.resetStreak();
  tb.gameModeCached = 'Invasion';
  await tb.onRoundEnded({ winner: { team: 2, tickets: 500 }, loser: { tickets: 0 } });
  assert(tb.winStreakCount === 0, 'Invasion Defender Non-Dominant Win (500 tickets) does NOT increment streak.');

  // Invasion Defender (Threshold 650): Win -> True
  await tb.resetStreak();
  tb.gameModeCached = 'Invasion';
  await tb.onRoundEnded({ winner: { team: 2, tickets: 700 }, loser: { tickets: 0 } });
  assert(tb.winStreakCount === 1, 'Invasion Defender Dominant Win (700 tickets) correctly increments streak.');

  // --- Phase 3.3: Streak & Scramble Triggering ---
  console.log('\n[Phase 3.3: Streak & Scramble Triggering]');

  // Sequence 1: Two dominant wins trigger scramble
  await tb.resetStreak();
  tb.options.maxWinStreak = 2;
  tb.gameModeCached = 'RAAS';
  await tb.onRoundEnded({ winner: { team: 1, tickets: 400 }, loser: { tickets: 0 } });
  assert(tb.winStreakCount === 1, 'Sequence 1.1: First dominant win sets streak to 1.');
  assert(tb._scramblePending === false, 'Sequence 1.1: Scramble is NOT pending after first win.');

  await tb.onRoundEnded({ winner: { team: 1, tickets: 400 }, loser: { tickets: 0 } });
  assert(tb.winStreakCount === 2, 'Sequence 1.2: Second dominant win sets streak to 2.');
  assert(tb._scramblePending === true, 'Sequence 1.2: Scramble IS pending after second win.');
  await tb.cancelPendingScramble(null, null, true); // Clean up for next test

  // Sequence 2: Streak Breaker
  await tb.resetStreak();
  tb.gameModeCached = 'RAAS';
  await tb.onRoundEnded({ winner: { team: 1, tickets: 400 }, loser: { tickets: 0 } });
  assert(tb.winStreakCount === 1, 'Sequence 2.1: First dominant win sets streak to 1.');

  await tb.onRoundEnded({ winner: { team: 2, tickets: 50 }, loser: { tickets: 0 } });
  assert(tb.winStreakCount === 0, 'Sequence 2.2: Non-dominant win by other team resets streak to 0.');

  // Sequence 3: Single Round Trigger
  await tb.resetStreak();
  tb.options.enableSingleRoundScramble = true;
  tb.options.singleRoundScrambleThreshold = 500;
  tb.gameModeCached = 'RAAS';
  await tb.onRoundEnded({ winner: { team: 1, tickets: 600 }, loser: { tickets: 99 } }); // Margin 501
  assert(tb._scramblePending === true, 'Sequence 3: Single round scramble is triggered by massive ticket margin.');
  await tb.cancelPendingScramble(null, null, true); // Clean up
  tb.options.enableSingleRoundScramble = false; // Reset option

  // --- Phase 3.4: Announcement & Post-Scramble Reset ---
  console.log('\n[Phase 3.4: Announcement & Post-Scramble Reset]');

  // Test scramble announcement
  await tb.resetStreak();
  capturedBroadcasts.length = 0; // Clear broadcast history
  tb.options.maxWinStreak = 1;
  await tb.onRoundEnded({ winner: { team: 1, tickets: 400 }, loser: { tickets: 0 } });
  const announcement = capturedBroadcasts.find((msg) => msg.includes('Scramble in'));
  assert(!!announcement, 'Scramble announcement broadcast was captured.');
  if (announcement) {
    assert(announcement.includes('1 dominant wins'), 'Announcement includes correct win count.');
  }

  // Test post-scramble reset
  // We can call executeScramble directly to test the reset logic.
  // Populate server with unbalanced teams to ensure scramble generates moves and triggers the success path.
  // Note: transformSquadJSData filters out players without eosID, so each mock player needs one.
  // Also need players on BOTH teams (heavily imbalanced) so the scrambler has somewhere to swap to.
  tb.server.players = [
    ...Array.from({ length: 9 }, (_, i) => ({
      eosID: `mock_eos_t1_${i}`,
      steamID: `765611980000000${i}`,
      name: `T1Player${i}`,
      teamID: 1,
      squadID: null,
      roles: ['Rifleman']
    })),
    {
      eosID: 'mock_eos_t2_0',
      steamID: '76561198000000099',
      name: 'T2Player0',
      teamID: 2,
      squadID: null,
      roles: ['Rifleman']
    }
  ];

  await tb.executeScramble(false); // isSimulated = false
  assert(tb.winStreakCount === 0, 'executeScramble resets the win streak count to 0.');
  assert(tb._scrambleInProgress === false, 'Scramble is no longer in progress after execution.');

  // --- Phase 3.5: !scramble matchend (deferred round-end scramble) ---
  console.log('\n[Phase 3.5: !scramble matchend]');

  // Armed flag is consumed at round end and initiates the (countdown) scramble + announcement.
  await tb.resetStreak();
  tb.manuallyDisabled = false;
  tb.options.enableWinStreakTracking = true;
  tb.gameModeCached = 'RAAS';
  capturedBroadcasts.length = 0;
  tb._scrambleOnRoundEnd = true;
  await tb.onRoundEnded({ winner: { team: 1, tickets: 50 }, loser: { tickets: 0 } }); // non-dominant: no auto-scramble
  assert(tb._scrambleOnRoundEnd === false, 'matchend: armed flag is consumed at round end.');
  assert(tb._scramblePending === true, 'matchend: a scramble is initiated at round end.');
  assert(!!capturedBroadcasts.find((m) => m.includes('Match-end scramble in')), 'matchend: round-end announcement is broadcast.');
  await tb.cancelPendingScramble(null, null, true);

  // Fires even when win-streak tracking is disabled (it's an explicit admin command).
  await tb.resetStreak();
  tb.manuallyDisabled = true;
  tb._scrambleOnRoundEnd = true;
  await tb.onRoundEnded({ winner: { team: 1, tickets: 400 }, loser: { tickets: 0 } });
  assert(tb._scramblePending === true, 'matchend: fires at round end even when tracking is disabled.');
  await tb.cancelPendingScramble(null, null, true);
  tb.manuallyDisabled = false;

  // If another scramble is already pending at round end, matchend must not double up (and not announce).
  tb._scrambleOnRoundEnd = true;
  tb._scramblePending = true;
  capturedBroadcasts.length = 0;
  await tb.onRoundEnded({ winner: { team: 1, tickets: 50 }, loser: { tickets: 0 } });
  assert(tb._scrambleOnRoundEnd === false, 'matchend: flag consumed even when another scramble is pending.');
  assert(!capturedBroadcasts.find((m) => m.includes('Match-end scramble in')), 'matchend: no announcement when another scramble is already pending.');
  tb._scramblePending = false;

  // Command layer: arm via "!scramble matchend", then abort via "!scramble cancel".
  // requireScrambleConfirmation defaults to true and would divert the command into the confirmation gate.
  tb.options.requireScrambleConfirmation = false;
  tb._scrambleOnRoundEnd = false;
  await tb.onScrambleCommand({ message: 'matchend', chat: 'ChatAdmin', steamID: 'admin1', player: { name: 'Admin', steamID: 'admin1' } });
  assert(tb._scrambleOnRoundEnd === true, 'matchend: command arms the round-end flag.');
  // Survives a restart: the arm is persisted to the DB and reads back parsed (what mount() restores).
  assert(typeof mockDbState.scrambleOnRoundEndBy === 'string' && mockDbState.scrambleOnRoundEndBy.includes('admin1'), 'matchend: armed state is persisted to the DB.');
  const reloadedArm = tb.db._parseArm(mockDbState.scrambleOnRoundEndBy);
  assert(reloadedArm && reloadedArm.steamID === 'admin1', 'matchend: persisted arm reads back on reload (survives restart).');
  await tb.onScrambleCommand({ message: 'cancel', chat: 'ChatAdmin', steamID: 'admin1', player: { name: 'Admin', steamID: 'admin1' } });
  assert(tb._scrambleOnRoundEnd === false, 'matchend: "!scramble cancel" clears the armed flag.');
  assert(mockDbState.scrambleOnRoundEndBy === null, 'matchend: cancel clears the persisted arm too.');

  // "matchend" must not combine with "now"/"dry" (dry would bypass the confirmation gate and arm a live scramble).
  await tb.onScrambleCommand({ message: 'matchend dry', chat: 'ChatAdmin', steamID: 'admin1', player: { name: 'Admin', steamID: 'admin1' } });
  assert(tb._scrambleOnRoundEnd === false, 'matchend: "matchend dry" combo is rejected, nothing armed.');

  // A dry run must NOT disarm a scheduled end-of-round scramble.
  tb._scrambleOnRoundEnd = true;
  await tb.onScrambleCommand({ message: 'dry', chat: 'ChatAdmin', steamID: 'admin1', player: { name: 'Admin', steamID: 'admin1' } });
  assert(tb._scrambleOnRoundEnd === true, 'matchend: a dry run does not disarm the scheduled scramble.');
  tb._scrambleOnRoundEnd = false;
  tb.options.requireScrambleConfirmation = true; // restore default

  // A typo'd argument must be rejected outright. It used to fall through to the bare-"!scramble" path,
  // overwrite the pending "matchend" confirmation, and turn the next "confirm" into a LIVE mid-round scramble.
  const admin = { message: '', chat: 'ChatAdmin', steamID: 'admin1', player: { name: 'Admin', steamID: 'admin1' } };
  tb.scrambleConfirmation = null;
  tb._scramblePending = false;
  capturedBroadcasts.length = 0;
  await tb.onScrambleCommand({ ...admin, message: 'matchend' });
  const typoReply = await tb.onScrambleCommand({ ...admin, message: 'confiirm' });
  assert(/Unknown argument/.test(typoReply || ''), 'typo: "confiirm" is rejected as an unknown argument.');
  assert(!!tb.scrambleConfirmation?.args?.includes('matchend'), 'typo: the pending matchend confirmation survives the typo.');
  await tb.onScrambleCommand({ ...admin, message: 'confirm' });
  assert(tb._scrambleOnRoundEnd === true, 'typo: "confirm" after a typo still arms the END-OF-ROUND scramble.');
  assert(tb._scramblePending === false, 'typo: no live mid-round scramble is started.');
  assert(capturedBroadcasts.length === 0, 'typo: nothing is broadcast to players (arming is silent, no countdown announcement).');
  await tb.onScrambleCommand({ ...admin, message: 'cancel' });

  // Match-identity gate: an arm carried across a restart into a LATER round is discarded (not fired),
  // and that round is still evaluated normally by the win-streak path (fall-through).
  await tb.resetStreak();
  tb.manuallyDisabled = false;
  tb.options.enableWinStreakTracking = true;
  tb.gameModeCached = 'RAAS';
  tb._scramblePending = false;
  capturedBroadcasts.length = 0;
  mockServer.matchStartTime = new Date(2000000); // this round (round B) started here
  tb._scrambleOnRoundEnd = true;
  tb._scrambleOnRoundEndBy = { steamID: 'admin1', name: 'Admin', matchStartTime: 1000000 }; // armed in round A
  await tb.onRoundEnded({ winner: { team: 1, tickets: 400 }, loser: { tickets: 0 } }); // dominant win in round B
  assert(tb._scrambleOnRoundEnd === false, 'matchend: an arm from a previous round (restart across a boundary) is discarded.');
  assert(!capturedBroadcasts.find((m) => m.includes('Match-end scramble in')), 'matchend: a stale cross-round arm does NOT scramble the wrong round.');
  assert(tb.winStreakCount === 1, 'matchend: after discarding a stale arm, the round is still evaluated normally (streak incremented).');

  // Restart WITHIN the same round: server.matchStartTime is recomputed as Date.now()-PLAYTIME (integer
  // seconds) on every poll, so it jitters by <1s across polls. The current value differs slightly from
  // the stamp but stays within tolerance → the arm must STILL fire (regression guard against strict-eq).
  await tb.resetStreak();
  tb._scramblePending = false;
  capturedBroadcasts.length = 0;
  mockServer.matchStartTime = new Date(3000450); // ~450ms intra-round jitter vs the stamp below
  tb._scrambleOnRoundEnd = true;
  tb._scrambleOnRoundEndBy = { steamID: 'admin1', name: 'Admin', matchStartTime: 3000000 }; // same round
  await tb.onRoundEnded({ winner: { team: 1, tickets: 50 }, loser: { tickets: 0 } });
  assert(tb._scramblePending === true, 'matchend: an arm still fires when the round start is within jitter tolerance (restart within the same round).');
  assert(!!capturedBroadcasts.find((m) => m.includes('Match-end scramble in')), 'matchend: within-tolerance arm broadcasts the round-end announcement.');
  await tb.cancelPendingScramble(null, null, true);

  // Arming stamps the current round's start time onto the arm (and persists it).
  tb.options.requireScrambleConfirmation = false;
  mockServer.matchStartTime = new Date(4000000);
  tb._scrambleOnRoundEnd = false;
  await tb.onScrambleCommand({ message: 'matchend', chat: 'ChatAdmin', steamID: 'admin1', player: { name: 'Admin', steamID: 'admin1' } });
  assert(tb._scrambleOnRoundEndBy?.matchStartTime === 4000000, 'matchend: arming stamps the round start time onto the arm.');
  assert(tb.db._parseArm(mockDbState.scrambleOnRoundEndBy)?.matchStartTime === 4000000, 'matchend: the round stamp is persisted to the DB.');
  await tb.onScrambleCommand({ message: 'cancel', chat: 'ChatAdmin', steamID: 'admin1', player: { name: 'Admin', steamID: 'admin1' } });
  tb.options.requireScrambleConfirmation = true;
  delete mockServer.matchStartTime;

  // "!scramble matchend <seconds>": one-time override of scrambleAnnouncementDelay for this round end.
  tb.options.requireScrambleConfirmation = true;
  tb.scrambleConfirmation = null;
  const delayConfirm = await tb.onScrambleCommand({ ...admin, message: 'matchend 5' });
  assert(/5s after round end/.test(delayConfirm || ''), 'matchend delay: the confirmation prompt quotes the override.');
  for (const [bad, expected] of [
    ['matchend 2', /between 3 and 120/],
    ['matchend 121', /between 3 and 120/],
    ['matchend -5', /Unknown argument/],
    ['matchend 5.5', /Unknown argument/],
    ['matchend abc', /Unknown argument/],
    ['matchend 5 10', /Unknown argument "10"/],
    ['5', /Unknown argument "5"/],
    ['now 5', /Unknown argument "5"/],
  ]) {
    const reply = await tb.onScrambleCommand({ ...admin, message: bad });
    assert(expected.test(reply || ''), `matchend delay: "${bad}" is rejected.`);
  }
  assert(tb._scrambleOnRoundEnd === false && tb._scramblePending === false, 'matchend delay: rejected input arms and starts nothing.');
  await tb.onScrambleCommand({ ...admin, message: 'confirm' });
  assert(tb._scrambleOnRoundEndBy?.delaySeconds === 5, 'matchend delay: the override survives rejected input and the confirmation step.');
  assert(tb.db._parseArm(mockDbState.scrambleOnRoundEndBy)?.delaySeconds === 5, 'matchend delay: the override is persisted with the arm (survives restart).');

  // Announcement and countdown must both run on the override, and the next arm must not inherit it.
  tb.options.requireScrambleConfirmation = false;
  const realInitiateScramble = tb.initiateScramble;
  let passedDelay;
  tb.initiateScramble = async (...callArgs) => { passedDelay = callArgs[4]; return true; };
  const endRound = () => tb.onRoundEnded({ winner: { team: 1, tickets: 50 }, loser: { tickets: 0 } });
  capturedBroadcasts.length = 0;
  await endRound();
  assert(!!capturedBroadcasts.find((m) => m.includes('Match-end scramble in 5s')), 'matchend delay: the round-end announcement quotes the override.');
  assert(passedDelay === 5, 'matchend delay: the countdown runs on the override.');
  await tb.onScrambleCommand({ ...admin, message: 'matchend' });
  capturedBroadcasts.length = 0;
  await endRound();
  assert(!!capturedBroadcasts.find((m) => m.includes('Match-end scramble in 10s')), 'matchend delay: without a number the configured delay is announced again.');
  assert(passedDelay === 10, 'matchend delay: without a number the countdown runs on the configured delay again.');
  tb.initiateScramble = realInitiateScramble;

  // "confirm" runs the STORED command, so extra arguments next to it must be rejected, not dropped:
  // "confirm matchend 30" on a pending bare "!scramble" would otherwise scramble mid-round.
  tb.options.requireScrambleConfirmation = true;
  await tb.onScrambleCommand({ ...admin, message: '' });
  const mixedConfirm = await tb.onScrambleCommand({ ...admin, message: 'confirm matchend 30' });
  assert(/on its own/.test(mixedConfirm || ''), 'confirm: extra arguments are rejected.');
  assert(tb._scramblePending === false && tb._scrambleOnRoundEnd === false, 'confirm: extra arguments start and arm nothing.');
  assert(tb.scrambleConfirmation?.args?.length === 0, 'confirm: the pending confirmation survives the rejected input.');
  await tb.onScrambleCommand({ ...admin, message: 'cancel' });

  // Same syntax through the Discord handler.
  const discordReplies = [];
  const discordScramble = (content) => tb.handleDiscordScrambleCommand({ content, author: { username: 'DiscordAdmin' }, reply: async (m) => discordReplies.push(m) });
  tb.options.requireScrambleConfirmation = true;
  await discordScramble('!scramble matchend 7');
  await discordScramble('!scramble matchend 500');
  assert(/between 3 and 120/.test(discordReplies.at(-1).content), 'matchend delay (Discord): out-of-range value is rejected.');
  await discordScramble('!scramble confirm');
  assert(tb._scrambleOnRoundEndBy?.delaySeconds === 7, 'matchend delay (Discord): the override is armed after confirming.');
  assert(/7s after/.test(discordReplies.at(-1)), 'matchend delay (Discord): the reply quotes the override.');
  await discordScramble('!scramble cancel');
  await discordScramble('!scramble');
  await discordScramble('!scramble confirm matchend 30');
  assert(/on its own/.test(discordReplies.at(-1).content), 'confirm (Discord): extra arguments are rejected.');
  assert(tb._scramblePending === false && tb._scrambleOnRoundEnd === false, 'confirm (Discord): extra arguments start and arm nothing.');
  await discordScramble('!scramble cancel');
  // The error echoes user input, so the reply must have every mention disabled.
  await discordScramble('!scramble x"@everyone"x');
  assert(discordReplies.at(-1).allowedMentions?.parse?.length === 0, 'typo (Discord): the echoed input cannot ping anyone.');

  // --- Phase 3.6: NEW_GAME discards a pending scramble countdown ---
  console.log('\n[Phase 3.6: NEW_GAME discards a pending countdown]');

  // A countdown armed in the previous round must not fire into the new one: at NEW_GAME the teams are
  // freshly assigned (and teamIDs stay null for 30-60s), so it would scramble the wrong round.
  // The timer, not _scramblePending, has to drive the cleanup: resetStreak() clears that flag on its
  // own right after the seed/streak paths arm the countdown, so the flag is already false here.
  await tb.resetStreak();
  tb._scramblePending = false;
  tb._scrambleInProgress = false;
  tb.options.scrambleAnnouncementDelay = 0.05; // 50ms countdown, fires while this test is still running
  let countdownExecutions = 0;
  tb.executeScramble = async () => {
    countdownExecutions++;
    return true;
  };
  await tb.initiateScramble(false, false);
  assert(!!tb._scrambleCountdownTimeout, 'newgame: initiateScramble arms a countdown timer.');
  tb._scramblePending = false; // simulate the flag going false while the countdown is still armed
  await tb.onNewGame({ layer: { gamemode: 'RAAS', name: 'Yehorivka_RAAS_v1' } });
  assert(!tb._scrambleCountdownTimeout, 'newgame: the pending countdown timer is cleared at NEW_GAME.');
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert(countdownExecutions === 0, 'newgame: a countdown from the previous round does not execute in the new round.');
  delete tb.executeScramble;
  tb.options.scrambleAnnouncementDelay = defaultTestOptions.scrambleAnnouncementDelay;
  clearTimeout(tb._abbreviationPollStartTimeout); // onNewGame schedules abbreviation polling 5 min out

  // --- Phase 3.7: Seed auto-scramble (independent of win-streak tracking) ---
  console.log('\n[Phase 3.7: Seed auto-scramble]');

  // Capture what onRoundEnded actually reported for the round — the JSONL row and the DB row are
  // built from the same object, and the seed path's outcome fields live or die with it.
  const capturedReports = [];
  const realInsertRoundReport = tb.db.insertRoundReport.bind(tb.db);
  tb.db.insertRoundReport = async (row) => {
    capturedReports.push(row);
  };
  tb.options.enableDatabaseLogging = true;

  const seedRoundSetup = async () => {
    await tb.resetStreak();
    tb._scramblePending = false;
    tb._scrambleOnRoundEnd = false;
    tb.gameModeCached = 'Seed';
    tb.layerNameCached = 'Logar_Seed_v1';
    capturedBroadcasts.length = 0;
    capturedReports.length = 0;
  };

  // The fix: a Seed round ends while win-streak tracking is off in the config -> still scrambles.
  tb.options.enableWinStreakTracking = false;
  tb.manuallyDisabled = false;
  await seedRoundSetup();
  await tb.onRoundEnded({ winner: { team: 1, tickets: 50 }, loser: { tickets: 0 } });
  assert(tb._scramblePending === true, 'seed: scrambles with enableWinStreakTracking = false.');
  assert(!!capturedBroadcasts.find((m) => m.includes('Seed scramble in')), 'seed: announcement is broadcast with tracking disabled.');
  await tb.cancelPendingScramble(null, null, true);

  // ...but "!teambalancer off" IS the kill switch: it stops the seed trigger too. Asserted on what
  // the round DOES as well as what it skips — the disabled round now takes the fall-through path,
  // and asserting only absences let a dropped poller teardown ship green once already.
  tb.manuallyDisabled = true;
  await seedRoundSetup();
  tb.startPollingTeamAbbreviations();
  await tb.onRoundEnded({ winner: { team: 1, tickets: 50 }, loser: { tickets: 0 } });
  assert(tb._scramblePending === false, 'seed: does NOT scramble when manually disabled.');
  assert(capturedBroadcasts.length === 0, 'seed: nothing is broadcast when manually disabled.');
  assert(tb.seedAutoScrambleStatus() === 'OFF (plugin disabled)', 'seed: status reports the manual toggle as the reason.');
  assert(tb._teamAbbreviationPollingInterval === null, 'seed: pollers are stopped on the disabled fall-through path.');
  assert(capturedReports.length === 1, 'seed: a disabled Seed round is still reported.');
  assert(capturedReports[0]?.scrambleCondition === 'None', 'seed: a disabled Seed round claims no scramble attribution.');

  // ...and "!teambalancer on" re-arms it. Driven through the real command so the DB persist path
  // runs, not by poking the field — that is what an admin actually does.
  // enableWinStreakTracking stays false here on purpose: the toggle alone must re-arm the trigger.
  await tb.onChatCommand({ message: 'on', chat: 'ChatAdmin', steamID: 'admin1', player: { name: 'Admin', steamID: 'admin1' } });
  assert(tb.manuallyDisabled === false, 'seed: precondition — "!teambalancer on" cleared the manual disable.');
  tb.manuallyDisabled = false; // belt and braces: assert() does not throw, so a failed precondition
                               // would otherwise leak a disabled plugin into every later phase
  await seedRoundSetup();
  await tb.onRoundEnded({ winner: { team: 1, tickets: 50 }, loser: { tickets: 0 } });
  assert(tb._scramblePending === true, 'seed: "!teambalancer on" re-arms the trigger.');
  await tb.cancelPendingScramble(null, null, true);

  // A Seed round that ends without a winner (admin switches the layer mid-seed) must still scramble.
  await seedRoundSetup();
  await tb.onRoundEnded({});
  assert(tb._scramblePending === true, 'seed: scrambles on a Seed round that ends without a winner.');
  await tb.cancelPendingScramble(null, null, true);

  // Must not over-fire: a non-Seed round with tracking disabled stays silent.
  await seedRoundSetup();
  tb.gameModeCached = 'RAAS';
  tb.layerNameCached = 'Gorodok_RAAS_v1';
  await tb.onRoundEnded({ winner: { team: 1, tickets: 400 }, loser: { tickets: 0 } });
  assert(tb._scramblePending === false, 'seed: a non-Seed round does not scramble when tracking is disabled.');
  assert(capturedBroadcasts.length === 0, 'seed: a non-Seed round broadcasts nothing when tracking is disabled.');

  // The seed trigger runs on its OWN countdown, not the global one — text and timer both. A
  // text-only check would pass while the setTimeout still ran on scrambleAnnouncementDelay, which
  // is the actual failure: that countdown outlives the seed round and NEW_GAME discards it.
  tb.options.seedScrambleAnnouncementDelay = 0.05; // fires while this test is still running
  let seedExecutions = 0;
  tb.executeScramble = async () => {
    seedExecutions++;
    return true;
  };
  await seedRoundSetup();
  await tb.onRoundEnded({ winner: { team: 1, tickets: 50 }, loser: { tickets: 0 } });
  assert(!!capturedBroadcasts.find((m) => m.includes('Seed scramble in 0.05s')), 'seed: the announcement quotes seedScrambleAnnouncementDelay, not the global delay.');
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert(seedExecutions === 1, 'seed: the countdown itself runs on seedScrambleAnnouncementDelay (10s global would not have fired).');
  delete tb.executeScramble;
  tb.options.seedScrambleAnnouncementDelay = defaultTestOptions.seedScrambleAnnouncementDelay;
  await tb.cancelPendingScramble(null, null, true);

  // Its own option still switches it off.
  tb.options.enableSeedAutoScramble = false;
  await seedRoundSetup();
  await tb.onRoundEnded({ winner: { team: 1, tickets: 50 }, loser: { tickets: 0 } });
  assert(tb._scramblePending === false, 'seed: enableSeedAutoScramble = false suppresses the scramble.');
  assert(capturedBroadcasts.length === 0, 'seed: nothing is broadcast when enableSeedAutoScramble = false.');
  tb.options.enableSeedAutoScramble = true;

  // Never scrambles off a guessed layer: this round's layer never resolved, so the caches are
  // null and only lastKnownGoodLayer (the PREVIOUS round's Seed layer) is available.
  await seedRoundSetup();
  tb.gameModeCached = null;
  tb.layerNameCached = null;
  tb.lastKnownGoodLayer = { gamemode: 'Seed', name: 'Logar_Seed_v1' };
  await tb.onRoundEnded({ winner: { team: 1, tickets: 50 }, loser: { tickets: 0 } });
  assert(tb._scramblePending === false, 'seed: a fallback (stale) layer does not trigger the seed scramble.');
  assert(capturedBroadcasts.length === 0, 'seed: nothing is broadcast when the layer is only a fallback guess.');
  tb.lastKnownGoodLayer = null;

  // Regression: the original path (tracking enabled) still fires.
  // The seed block returns, so _scramblePending survives — it must not fall through into
  // resetStreak('Ignored match ended'), which would clear it under an armed countdown.
  tb.options.enableWinStreakTracking = true;
  await seedRoundSetup();
  await tb.onRoundEnded({ winner: { team: 1, tickets: 400 }, loser: { tickets: 0 } });
  assert(tb._scramblePending === true, 'seed: still scrambles with tracking enabled (unchanged path).');
  assert(!!capturedBroadcasts.find((m) => m.includes('Seed scramble in')), 'seed: announcement is broadcast with tracking enabled.');
  await tb.cancelPendingScramble(null, null, true);

  // The early return must not cost the round its outcome data: the report is written by the
  // finally block for every path, so winner and tickets have to be parsed before the return.
  assert(capturedReports.length === 1, 'seed: the auto-scrambled round is still reported.');
  assert(capturedReports[0]?.winningTeamID === 1, 'seed report: winning team is recorded.');
  assert(capturedReports[0]?.winnerTickets === 400 && capturedReports[0]?.loserTickets === 0, 'seed report: ticket counts are recorded.');
  assert(capturedReports[0]?.ticketMargin === 400, 'seed report: ticket margin is recorded.');
  assert(capturedReports[0]?.winnerName === 'Team 1' && capturedReports[0]?.loserName === 'Team 2', 'seed report: team names are recorded.');
  assert(capturedReports[0]?.scrambleCondition === 'Seed Auto Scramble', 'seed report: the scramble is attributed to the seed trigger.');

  // A streak carried into the Seed round must not survive it. Asserted with a NON-zero streak:
  // seedRoundSetup() zeroes the counter, so asserting 0 after a fresh setup proves nothing.
  await seedRoundSetup();
  tb.winStreakTeam = 1;
  tb.winStreakCount = 1;
  tb.consecutiveWinsTeam = 1;
  tb.consecutiveWinsCount = 1;
  await tb.onRoundEnded({ winner: { team: 1, tickets: 400 }, loser: { tickets: 0 } });
  assert(tb.winStreakCount === 0, 'seed: a carried-over win streak is reset by the Seed round.');
  assert(tb.consecutiveWinsCount === 0, 'seed: a carried-over consecutive-win count is reset too.');
  assert(tb._scramblePending === true, 'seed: resetting the streak does not disarm the countdown.');
  await tb.cancelPendingScramble(null, null, true);

  // Only for Seed rounds the operator excluded from tracking: take "Seed" out of ignoredGameModes
  // and the round must be streak-evaluated like any other mode instead of auto-scrambled.
  await seedRoundSetup();
  tb.options.ignoredGameModes = ['Jensen'];
  tb.options.maxWinStreak = 2; // Phase 3.4 left it at 1; a dominant win would trigger a scramble.
  await tb.onRoundEnded({ winner: { team: 1, tickets: 400 }, loser: { tickets: 0 } });
  assert(!capturedBroadcasts.find((m) => m.includes('Seed scramble in')), 'seed: no auto-scramble when Seed is not in ignoredGameModes.');
  assert(tb.winStreakCount === 1, 'seed: a non-ignored Seed round is win-streak evaluated instead.');
  assert(tb._scramblePending === false, 'seed: a non-ignored Seed round below the streak threshold arms nothing.');
  tb.options.ignoredGameModes = ['Seed', 'Jensen'];
  tb.options.maxWinStreak = 1;

  // "!teambalancer off" must not orphan an armed seed countdown: it calls resetStreak, which must
  // leave _scramblePending alone so the admin can still abort with "!scramble cancel".
  await seedRoundSetup();
  await tb.onRoundEnded({ winner: { team: 1, tickets: 50 }, loser: { tickets: 0 } });
  assert(tb._scramblePending === true, 'off: precondition — a seed countdown is armed.');
  await tb.onChatCommand({ message: 'off', chat: 'ChatAdmin', steamID: 'admin1', player: { name: 'Admin', steamID: 'admin1' } });
  assert(tb._scramblePending === true, 'off: "!teambalancer off" leaves the armed countdown visible.');
  assert((await tb.cancelPendingScramble('admin1', null, true)) === true, 'off: the countdown can still be cancelled after "!teambalancer off".');
  await tb.onChatCommand({ message: 'on', chat: 'ChatAdmin', steamID: 'admin1', player: { name: 'Admin', steamID: 'admin1' } });

  // Tracking enabled + no winner: must scramble WITHOUT also reporting the round as a draw.
  await seedRoundSetup();
  await tb.onRoundEnded({});
  assert(tb._scramblePending === true, 'seed: a winner-less Seed round scrambles with tracking enabled.');
  assert(!capturedBroadcasts.find((m) => m.includes('Draw')), 'seed: a winner-less Seed round does not also broadcast the draw message.');
  await tb.cancelPendingScramble(null, null, true);

  // Another scramble already pending: no second announcement, no false report attribution, and
  // the round-end poller teardown still happens before the early return.
  await seedRoundSetup();
  tb._scramblePending = true;
  tb.startPollingTeamAbbreviations();
  await tb.onRoundEnded({ winner: { team: 1, tickets: 50 }, loser: { tickets: 0 } });
  assert(!capturedBroadcasts.find((m) => m.includes('Seed scramble in')), 'seed: no announcement when another scramble is already pending.');
  assert(capturedReports.length === 1 && capturedReports[0].scrambleCondition === 'None', 'seed: a skipped scramble is still reported, without attribution.');
  assert(tb._teamAbbreviationPollingInterval === null, 'seed: pollers are stopped even when the scramble is skipped.');
  tb._scramblePending = false;

  // A Seed round never feeds the streak, even on the skip path — the old ignored-match branch
  // always reset, and the early return must not cost that.
  await seedRoundSetup();
  tb.winStreakTeam = 1;
  tb.winStreakCount = 1;
  tb._scramblePending = true;
  await tb.onRoundEnded({ winner: { team: 1, tickets: 50 }, loser: { tickets: 0 } });
  assert(tb.winStreakCount === 0, 'seed: the streak is reset even when the scramble is skipped.');
  tb._scramblePending = false;

  // Duplicate ROUND_ENDED for the same round: the second one must not slip into the first one's
  // await windows and arm a second scramble. Fired without awaiting the first on purpose.
  await seedRoundSetup();
  const firstRound = tb.onRoundEnded({ winner: { team: 1, tickets: 50 }, loser: { tickets: 0 } });
  const duplicateRound = tb.onRoundEnded({ winner: { team: 1, tickets: 50 }, loser: { tickets: 0 } });
  await Promise.all([firstRound, duplicateRound]);
  assert(capturedBroadcasts.filter((m) => m.includes('Seed scramble in')).length === 1, 'reentrancy: a duplicate ROUND_ENDED announces only once.');
  assert(capturedReports.length === 1, 'reentrancy: a duplicate ROUND_ENDED writes only one round report.');
  assert(tb._roundEndInFlight === false, 'reentrancy: the in-flight guard is released afterwards.');
  await tb.cancelPendingScramble(null, null, true);

  // A throw AFTER a countdown was armed must not orphan the timer: the catch in onRoundEnded used
  // to drop _scramblePending on its own, which left the timer running but invisible to
  // cancelPendingScramble() — an admin could no longer abort a scramble that still fired.
  await seedRoundSetup();
  await tb.initiateScramble(false, false);
  assert(!!tb._scrambleCountdownTimeout, 'catch: precondition — a countdown is armed.');
  const realIsIgnoredMatch = tb.isIgnoredMatch.bind(tb);
  tb.isIgnoredMatch = () => {
    throw new Error('forced failure after the countdown was armed');
  };
  await tb.onRoundEnded({ winner: { team: 1, tickets: 50 }, loser: { tickets: 0 } });
  tb.isIgnoredMatch = realIsIgnoredMatch;
  assert(tb._scrambleCountdownTimeout === null, 'catch: a throw clears the armed countdown timer, not just the flag.');
  assert(tb._scramblePending === false, 'catch: the pending flag and the timer end in the same state.');
  assert(tb._roundEndInFlight === false, 'catch: the in-flight guard is released after a throw.');

  // The armed match-end path tears the pollers down on BOTH branches — here the skip branch.
  await seedRoundSetup();
  tb.gameModeCached = 'RAAS';
  tb.layerNameCached = null;
  tb._scrambleOnRoundEnd = true;
  tb._scramblePending = true;
  tb.startPollingTeamAbbreviations();
  await tb.onRoundEnded({ winner: { team: 1, tickets: 50 }, loser: { tickets: 0 } });
  assert(tb._teamAbbreviationPollingInterval === null, 'matchend: pollers are stopped even when the armed scramble is skipped.');
  tb._scramblePending = false;
  tb._scrambleOnRoundEnd = false;

  // unmount() must not leave the pending flag latched — it kills the countdown timer, so nothing
  // would ever clear the flag again and every later trigger would refuse silently.
  tb._scramblePending = true;
  await tb.unmount();
  assert(tb._scramblePending === false, 'unmount: a pending scramble flag is cleared with the countdown it kills.');
  await tb.mount();
  tb._stopPolling(); // mount() restarted the abbreviation poller

  // Status surfaces must not claim the trigger is armed when ignoredGameModes cannot match Seed.
  tb.options.ignoredGameModes = ['Jensen'];
  assert(tb.seedAutoScrambleStatus() === 'OFF (Seed not in ignoredGameModes)', 'status: a Seed round outside ignoredGameModes is reported as not armed.');
  tb.options.ignoredGameModes = ['Seed', 'Jensen'];
  assert(tb.seedAutoScrambleStatus() === 'ON (at Seed round end)', 'status: armed again once Seed is ignored.');

  // A config blocker outranks the manual toggle: both restart-only reasons must be reported ahead
  // of the runtime-fixable one, or status sends an admin to "!teambalancer on" for a trigger that
  // still cannot fire afterwards.
  tb.options.ignoredGameModes = ['Jensen'];
  tb.manuallyDisabled = true;
  assert(tb.seedAutoScrambleStatus() === 'OFF (Seed not in ignoredGameModes)', 'status: the config blocker is reported ahead of the manual toggle.');
  tb.options.enableSeedAutoScramble = false;
  assert(tb.seedAutoScrambleStatus() === 'OFF (config)', 'status: the config option outranks everything.');
  tb.options.enableSeedAutoScramble = true;
  tb.options.ignoredGameModes = ['Seed', 'Jensen'];
  assert(tb.seedAutoScrambleStatus() === 'OFF (plugin disabled)', 'status: the manual toggle is reported once nothing in config blocks it.');
  tb.manuallyDisabled = false;

  // The status command must exercise the ARMED rendering — asserted before any "off" below flips
  // the state, and on the value, not just the label, or the assertion passes for every branch.
  const armedStatusReply = await tb.onChatCommand({ message: 'status', chat: 'ChatAdmin', steamID: 'admin1', player: { name: 'Admin', steamID: 'admin1' } });
  assert(/Seed Auto Scramble: ON \(at Seed round end\)/.test(armedStatusReply || ''), 'status: the status block reports the armed seed trigger.');

  // The seed note is admin-only: it belongs on the reply, not in the server-wide broadcast.
  capturedBroadcasts.length = 0;
  const offReply = await tb.onChatCommand({ message: 'off', chat: 'ChatAdmin', steamID: 'admin1', player: { name: 'Admin', steamID: 'admin1' } });
  assert(/Seed auto-scramble is off too/.test(offReply || ''), 'off: the admin reply says the seed trigger stopped too.');
  assert(!capturedBroadcasts.find((m) => m.includes('Seed auto-scramble')), 'off: the server-wide broadcast does not leak the seed note to players.');
  const onReply = await tb.onChatCommand({ message: 'on', chat: 'ChatAdmin', steamID: 'admin1', player: { name: 'Admin', steamID: 'admin1' } });
  assert(/Seed auto-scramble re-armed/.test(onReply || ''), 'on: the admin reply names the side effect the toggle just had.');
  tb.manuallyDisabled = false;

  // "Win streak tracking enabled." is a lie on a server whose config flag is off — the toggle
  // clears the manual disable, it does not override the config.
  tb.options.enableWinStreakTracking = false;
  assert(/stays off in config/.test(tb.enableConfirmationText()), 'on: the reply does not claim tracking is on when the config flag is off.');
  tb.options.enableWinStreakTracking = true;
  assert(/^Win streak tracking enabled\./.test(tb.enableConfirmationText()), 'on: the plain wording is used when tracking really is on.');

  // The note must not go silent for a layer-name match: ignoredGameModes ["Logar"] on
  // Logar_Seed_v1 arms the trigger, but the config-only probe cannot see it. Silence there hides
  // a behaviour change the command really made.
  tb.options.ignoredGameModes = ['Logar'];
  assert(tb.seedScrambleOffNote() !== '', 'off: the note survives a layer-name-only ignoredGameModes match.');
  tb.options.ignoredGameModes = ['Seed', 'Jensen'];
  tb.options.enableSeedAutoScramble = false;
  assert(tb.seedScrambleOffNote() === '', 'off: the note is withheld when the config option is off.');
  tb.options.enableSeedAutoScramble = true;

  // An already-armed countdown is NOT stopped by the toggle, so the note must not claim it was —
  // it has to point at the command that actually reaches it.
  tb._scramblePending = true;
  assert(/!scramble cancel/.test(tb.seedScrambleOffNote()), 'off: an armed countdown is reported as still running, with the command that stops it.');
  assert(!/off too/.test(tb.seedScrambleOffNote()), 'off: the note does not claim a stop that did not happen.');
  tb._scramblePending = false;

  // Restore defaults for any phase added after this one.
  tb.db.insertRoundReport = realInsertRoundReport;
  tb.options.enableDatabaseLogging = false;
  tb.gameModeCached = 'RAAS';
  tb.layerNameCached = null;
  tb.manuallyDisabled = false;
  tb.options.enableWinStreakTracking = true;
  tb.options.enableSeedAutoScramble = true;

  // --- Phase 3.8: NEW_GAME team flip survives a failed DB write ---
  console.log('\n[Phase 3.8: NEW_GAME flip without DB]');

  // Team IDs swap sides every round. If the flipped state cannot be persisted, the in-memory
  // streak must still follow the team, or it points at the wrong side for the whole round.
  tb.winStreakTeam = 1;
  tb.winStreakCount = 1;
  tb.consecutiveWinsTeam = 1;
  tb.consecutiveWinsCount = 1;
  const realSaveState = tb.db.saveState.bind(tb.db);
  tb.db.saveState = async () => null; // what tb-database returns when the write fails
  await tb.onNewGame({ layer: { gamemode: 'RAAS', name: 'Yehorivka_RAAS_v1' } });
  clearTimeout(tb._abbreviationPollStartTimeout);
  assert(tb.winStreakTeam === 2, 'newgame: win streak team is flipped in memory when saveState fails.');
  assert(tb.consecutiveWinsTeam === 2, 'newgame: consecutive-wins team is flipped in memory when saveState fails.');
  assert(tb.winStreakCount === 1 && tb.consecutiveWinsCount === 1, 'newgame: streak counts are kept when saveState fails.');
  tb.db.saveState = realSaveState;
  await tb.resetStreak();

  // --- Phase 3.9: A round whose layer never resolved does not feed the streak ---
  console.log('\n[Phase 3.9: Unclassifiable round]');

  // No layer since startup and nothing to fall back on: the round could be a Seed round, so it must
  // neither count toward the streak nor reset it.
  tb.options.maxWinStreak = 2;
  tb.gameModeCached = 'RAAS';
  await tb.onRoundEnded({ winner: { team: 1, tickets: 400 }, loser: { tickets: 0 } }); // streak 1, persisted
  assert(tb.winStreakTeam === 1 && tb.winStreakCount === 1, 'unresolved layer: setup round starts a streak.');
  tb.gameModeCached = null;
  tb.layerNameCached = null;
  tb.lastKnownGoodLayer = null;
  await tb.onRoundEnded({ winner: { team: 1, tickets: 400 }, loser: { tickets: 0 } });
  assert(tb.winStreakTeam === 1 && tb.winStreakCount === 1, 'unresolved layer: streak is left unchanged.');
  assert(tb._scramblePending === false, 'unresolved layer: no scramble is armed.');
  // resolveLayerInfo() stores the 'Unknown' placeholder for a layer object without name and mode.
  // That is just as unclassifiable as null.
  tb.gameModeCached = 'Unknown';
  tb.layerNameCached = 'Unknown';
  await tb.onRoundEnded({ winner: { team: 1, tickets: 400 }, loser: { tickets: 0 } });
  assert(tb.winStreakTeam === 1 && tb.winStreakCount === 1 && tb._scramblePending === false,
    "unresolved layer: an 'Unknown' layer leaves the streak unchanged too.");
  await tb.cancelPendingScramble(null, null, true);
  await tb.resetStreak();
  tb.gameModeCached = 'RAAS';

  // --- Phase 3.10: Move verification does not hang on a stuck RCON ---
  console.log('\n[Phase 3.10: SwapExecutor verification timeout]');

  // updatePlayerList() is an RCON round-trip with no timeout of its own. A refresh that never
  // returns must fall back to the session counters instead of blocking completeSession() forever.
  {
    const stuckServer = { players: [], updatePlayerList: () => new Promise(() => {}) };
    const executor = new SwapExecutor(stuckServer, { maxScrambleCompletionTime: 100 });
    executor.activeSession = { startTime: Date.now(), totalMoves: 2, movesSent: 1, failedMoves: 1 };
    const result = await Promise.race([
      executor.verifyMoves(),
      new Promise((resolve) => setTimeout(() => resolve('hung'), 2000))
    ]);
    assert(result !== 'hung', 'verify: a stuck updatePlayerList() does not hang verification.');
    assert(result?.movedSuccessfully === 1 && result?.failedToMove === 1, 'verify: falls back to the session counters after the timeout.');
  }

  // Verification names the players still on the wrong team; disconnected ones are not failures.
  {
    const server = {
      players: [
        { eosID: 'moved', name: 'MovedPlayer', teamID: 2 },
        { eosID: 'stuck', name: 'StuckPlayer', teamID: 1 }
      ],
      updatePlayerList: async () => {}
    };
    const executor = new SwapExecutor(server, { maxScrambleCompletionTime: 1000 });
    executor.activeSession = { startTime: Date.now(), totalMoves: 3, movesSent: 3, failedMoves: 0 };
    for (const eosID of ['moved', 'stuck', 'gone']) executor.sessionMoves.set(eosID, { targetTeamID: 2 });
    const result = await executor.verifyMoves();
    assert(JSON.stringify(result.failedNames) === JSON.stringify(['StuckPlayer']), 'verify: failedNames lists only the player still on the wrong team.');
  }

  // --- Phase 3.11: Territory Control thresholds ---
  console.log('\n[Phase 3.11: Territory Control thresholds]');

  // SquadJS hands TC over as "Territory Control" or "TC". Its own thresholds replace the standard
  // ones only when set; null keeps the RAAS/AAS scale.
  tb.options.maxWinStreak = 3; // a dominant win must not arm a streak scramble in this phase
  tb.options.tcDominantThreshold = 500; // standard (minTicketsToCountAsDominantWin) is 300 here
  await tb.resetStreak();
  tb.gameModeCached = 'Territory Control';
  await tb.onRoundEnded({ winner: { team: 1, tickets: 400 }, loser: { tickets: 0 } });
  assert(tb.winStreakCount === 0, 'TC: a 400-ticket win is not dominant under tcDominantThreshold 500.');
  await tb.resetStreak();
  tb.gameModeCached = 'TC';
  await tb.onRoundEnded({ winner: { team: 1, tickets: 600 }, loser: { tickets: 0 } });
  assert(tb.winStreakCount === 1, 'TC: a 600-ticket win is dominant under tcDominantThreshold 500 ("TC" spelling).');
  await tb.resetStreak();
  tb.options.tcDominantThreshold = null;
  tb.gameModeCached = 'Territory Control';
  await tb.onRoundEnded({ winner: { team: 1, tickets: 400 }, loser: { tickets: 0 } });
  assert(tb.winStreakCount === 1, 'TC: tcDominantThreshold null falls back to the standard threshold.');
  await tb.resetStreak();
  tb.options.enableSingleRoundScramble = true;
  tb.options.singleRoundScrambleThreshold = 500;
  tb.options.tcSingleRoundScrambleThreshold = 800;
  await tb.onRoundEnded({ winner: { team: 1, tickets: 600 }, loser: { tickets: 0 } });
  assert(tb._scramblePending === false, 'TC: a 600-ticket margin does not trigger the single-round scramble under tcSingleRoundScrambleThreshold 800.');
  await tb.cancelPendingScramble(null, null, true);
  await tb.resetStreak();
  tb.gameModeCached = 'RAAS';
  await tb.onRoundEnded({ winner: { team: 1, tickets: 600 }, loser: { tickets: 0 } });
  assert(tb._scramblePending === true, 'TC: tcSingleRoundScrambleThreshold does not apply to RAAS.');
  await tb.cancelPendingScramble(null, null, true);
  await tb.resetStreak();
  // Only tcDominantThreshold set: TC's single-round threshold falls back to the standard 500, below
  // TC dominance. Mount validation must lift it, or a TC win that is not even dominant scrambles.
  tb.options.tcSingleRoundScrambleThreshold = null;
  tb.options.tcDominantThreshold = 600;
  tb.validateOptions();
  assert(tb.options.tcSingleRoundScrambleThreshold === 650, `TC: validation lifts the TC single-round threshold above TC dominance (${tb.options.tcSingleRoundScrambleThreshold}).`);
  tb.gameModeCached = 'Territory Control';
  await tb.onRoundEnded({ winner: { team: 1, tickets: 550 }, loser: { tickets: 0 } });
  assert(tb._scramblePending === false, 'TC: a 550-ticket win below TC dominance (600) does not trigger a single-round scramble.');
  await tb.cancelPendingScramble(null, null, true);
  await tb.resetStreak();
  tb.options.tcDominantThreshold = null;
  tb.gameModeCached = 'RAAS';
  tb.options.enableSingleRoundScramble = false;
  tb.options.tcSingleRoundScrambleThreshold = null;
  tb.options.maxWinStreak = 2;

  // --- Phase 3.12: Dry-run plans go to the admin channel ---
  console.log('\n[Phase 3.12: Dry-run plan routing]');

  // A dry run answers the admin who typed it, so its plan belongs next to their command in the admin
  // channel. Live plans stay in the report channel, which is the archive.
  {
    const adminSends = [];
    const reportSends = [];
    tb.discordChannel = { send: async (data) => { adminSends.push(data); } };
    tb.discordReportChannel = { send: async (data) => { reportSends.push(data); } };
    tb.options.postScrambleDetails = true;
    tb.server.players = [
      ...Array.from({ length: 9 }, (_, i) => ({ eosID: `route_t1_${i}`, steamID: `7656119810000000${i}`, name: `RouteT1_${i}`, teamID: 1, squadID: null, roles: ['Rifleman'] })),
      { eosID: 'route_t2_0', steamID: '76561198100000099', name: 'RouteT2_0', teamID: 2, squadID: null, roles: ['Rifleman'] }
    ];
    const planTitle = (sends, text) => sends.some((d) => d.embeds?.[0]?.title?.includes(text));

    await tb.executeScramble(true);
    await new Promise((resolve) => setImmediate(resolve));
    assert(planTitle(adminSends, 'Dry Run'), 'dry run: the plan is posted to the admin channel.');
    assert(!planTitle(reportSends, 'Dry Run'), 'dry run: the plan is not posted to the report channel.');

    await tb.executeScramble(false);
    await new Promise((resolve) => setImmediate(resolve));
    assert(planTitle(reportSends, 'Execution Plan'), 'live: the plan is still posted to the report channel.');

    tb.discordChannel = null;
    tb.discordReportChannel = null;
    await tb.resetStreak();
  }

  // --- Phase 3.13: waitForCompletion waits for the verification step ---
  console.log('\n[Phase 3.13: SwapExecutor completion]');

  // The queue drains before completeSession() has verified the moves, so waiting on the queue alone
  // returned while verification was still running and the session report did not exist yet.
  {
    const server = {
      players: [{ eosID: 'slow1', steamID: 's1', name: 'Slow1', teamID: 1 }],
      rcon: {
        switchTeam: async (id, teamID) => { server.players[0].teamID = Number(teamID); },
        warn: async () => {}
      },
      updatePlayerList: () => new Promise((resolve) => setTimeout(resolve, 300))
    };
    const executor = new SwapExecutor(server, { changeTeamRetryInterval: 20, maxScrambleCompletionTime: 2000 });
    await executor.queueMove('slow1', 2);
    await executor.waitForCompletion(2000, 10);
    const report = executor.getLastSessionReport?.();
    assert(report?.movedSuccessfully === 1, 'executor: waitForCompletion returns only once the session report exists.');
  }

  // A cleanup() while completeSession() is verifying (unmount, error paths) must not throw or leave
  // the executor stuck in _completing, or every later scramble waits out the full timeout.
  {
    const rejections = [];
    const onRejection = (err) => rejections.push(err?.message || String(err));
    process.on('unhandledRejection', onRejection);
    const server = {
      players: [{ eosID: 'c1', steamID: 'c1', name: 'C1', teamID: 1 }],
      rcon: {
        switchTeam: async (id, teamID) => { server.players[0].teamID = Number(teamID); },
        warn: async () => {}
      },
      updatePlayerList: () => new Promise((resolve) => setTimeout(resolve, 200))
    };
    const executor = new SwapExecutor(server, { changeTeamRetryInterval: 20, maxScrambleCompletionTime: 2000 });
    await executor.queueMove('c1', 2);
    for (let i = 0; i < 400 && !executor._completing; i++) await new Promise((r) => setTimeout(r, 5));
    executor.cleanup();
    await new Promise((r) => setTimeout(r, 400));
    process.off('unhandledRejection', onRejection);
    assert(rejections.length === 0, `executor: a cleanup during verification throws nothing (${rejections.join('; ') || 'none'}).`);
    assert(executor._completing === false, 'executor: a cleanup during verification does not leave the executor stuck.');
  }

  // A move queued while the previous session is still being verified must not join that session's
  // move list: the new session's report would count the old moves too.
  {
    let refreshes = 0;
    const server = {
      players: [
        { eosID: 'oldA', steamID: 'oldA', name: 'OldA', teamID: 1 },
        { eosID: 'newB', steamID: 'newB', name: 'NewB', teamID: 1 }
      ],
      rcon: {
        switchTeam: async (id, teamID) => { server.players.find((p) => p.steamID === id).teamID = Number(teamID); },
        warn: async () => {}
      },
      updatePlayerList: () => new Promise((resolve) => setTimeout(resolve, refreshes++ === 0 ? 300 : 0))
    };
    const executor = new SwapExecutor(server, { changeTeamRetryInterval: 20, maxScrambleCompletionTime: 2000 });
    await executor.queueMove('oldA', 2);
    for (let i = 0; i < 400 && !executor._completing; i++) await new Promise((r) => setTimeout(r, 5));
    await executor.queueMove('newB', 2);
    await executor.waitForCompletion(3000, 10);
    const report = executor.getLastSessionReport();
    assert(report?.totalMoves === 1 && report?.movedSuccessfully === 1,
      `executor: a session started during the previous one's verification reports only its own moves (${report?.totalMoves} total).`);
  }

  // --- Phase 3.14: Per-scramble JSON report ---
  console.log('\n[Phase 3.14: Scramble report files]');
  // The files hold every player's name and SteamID, so an operator has to opt in.
  assert(TeamBalancer.optionsSpecification.scrambleReportPath.default === '', 'report: scramble reports are off unless scrambleReportPath is set.');
  {
    const reportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-scramble-reports-'));
    tb.options.scrambleReportPath = reportDir;
    tb.server.players = [
      ...Array.from({ length: 9 }, (_, i) => ({ eosID: `rep_t1_${i}`, steamID: `7656119820000000${i}`, name: `RepT1_${i}`, teamID: 1, squadID: null, roles: ['Rifleman'] })),
      { eosID: 'rep_t2_0', steamID: '76561198200000099', name: 'RepT2_0', teamID: 2, squadID: null, roles: ['Rifleman'] }
    ];
    await tb.executeScramble(true);
    await tb.executeScramble(false);
    const reports = fs.readdirSync(reportDir).map((f) => JSON.parse(fs.readFileSync(path.join(reportDir, f), 'utf8')));
    const dry = reports.find((r) => r.type === 'dry-run');
    const live = reports.find((r) => r.type === 'live');
    assert(reports.length === 2, `report: one file per scramble (${reports.length} written).`);
    assert(dry?.plan?.length > 0 && dry?.execution === null, 'report: a dry run records its plan and no execution results.');
    assert(live?.plan?.length > 0 && live?.execution?.totalMoves === live?.plan?.length, 'report: a live scramble records the execution results of its own moves.');
    assert(live?.preScrambleState?.t1Unassigned?.length === 9 && live?.preScrambleState?.t2Unassigned?.length === 1, 'report: the roster before the scramble is captured.');
    tb.options.scrambleReportPath = '';
    await tb.resetStreak();
  }

  // --- Phase 3.15: In-game diag is paged ---
  console.log('\n[Phase 3.15: Paged in-game diag]');

  // Squad shows one admin warn at a time and the next replaces it, so one long diag message is
  // unreadable. It goes out as three short pages, spaced out so each can be read.
  {
    const warns = [];
    const delays = [];
    const realWarn = tb.server.rcon.warn;
    const realSetTimeout = globalThis.setTimeout;
    tb.server.rcon.warn = async (id, msg) => { warns.push(msg); };
    globalThis.setTimeout = (fn, ms, ...args) => {
      if (ms >= 5000) { delays.push(ms); ms = 0; } // the page spacing; keeps this test fast
      return realSetTimeout(fn, ms, ...args);
    };
    try {
      await tb.onChatCommand({ message: 'diag', chat: 'ChatAdmin', steamID: 'admin1', player: { name: 'Admin', steamID: 'admin1' } });
    } finally {
      globalThis.setTimeout = realSetTimeout;
      tb.server.rcon.warn = realWarn;
    }
    const pages = warns.filter((w) => w.includes('TB Diag'));
    assert(pages.length === 3, `diag: sent as three pages (${pages.length}).`);
    assert(pages.every((p, i) => p.includes(`${i + 1}/3`)), 'diag: pages are numbered in order.');
    assert(pages.every((p) => p.split('\n').length <= 7), 'diag: every page is at most 7 lines.');
    assert(delays.length === 2, `diag: the pages are spaced out (${delays.length} pauses).`);
    const all = pages.join('\n');
    assert(['DB:', 'Scramble test:', 'Layer:', 'Players:', 'Squads:', 'Dominant:', 'TC:', 'Seed auto scramble:', 'Discord:'].every((k) => all.includes(k)),
      'diag: the pages still carry every section of the old message.');
  }

  // --- Final Report ---
  console.log(`\n🏁 All logic tests completed. Result: ${passCount}/${testCount} passed.`);
  if (passCount !== testCount) {
    console.error('⚠️ Some logic tests failed. Please review the output.');
  }
}

runPluginLogicTests().catch(console.error);