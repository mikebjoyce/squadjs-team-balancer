/**
 * ╔═══════════════════════════════════════════════════════════════╗
 * ║                     TEAM BALANCER PLUGIN                      ║
 * ╚═══════════════════════════════════════════════════════════════╝
 *
 * ─── PURPOSE ─────────────────────────────────────────────────────
 *
 * Main SquadJS plugin entry point for TeamBalancer. Tracks dominant
 * and consecutive win streaks, triggers squad-preserving scrambles,
 * and coordinates all sub-modules across the round lifecycle.
 *
 * ─── EXPORTS ─────────────────────────────────────────────────────
 *
 * TeamBalancer (default)
 *   Extends BasePlugin. Key public methods:
 *     mount()                          — Initialises DB, listeners, and Discord channels.
 *     unmount()                        — Removes all listeners and clears state.
 *     executeScramble(isSimulated)     — Runs the scramble algorithm and applies moves.
 *     cancelPendingScramble(...)       — Cancels a pending scramble countdown.
 *     resetStreak(reason)              — Resets win streak state and persists to DB.
 *     transformSquadJSData(squads, players) — Normalises SquadJS data for the Scrambler.
 *     buildRoundStartData()            — Snapshot of current teams (unused by TB directly).
 *
 * ─── DEPENDENCIES ────────────────────────────────────────────────
 *
 * BasePlugin (./base-plugin.js)
 *   SquadJS base class providing server, options, and connectors.
 * Logger (../../core/logger.js)
 *   Verbose logging throughout all event handlers.
 * TBDatabase (../utils/tb-database.js)
 *   SQLite persistence for win streak state and last scramble timestamp.
 * Scrambler (../utils/tb-scrambler.js)
 *   Squad-preserving scramble algorithm. Returns a swap plan.
 * SwapExecutor (../utils/tb-swap-executor.js)
 *   Executes swap plans via RCON with retry logic and timeout protection.
 * CommandHandlers (../utils/tb-commands.js)
 *   In-game and Discord command registration (!teambalancer, !scramble).
 * DiscordHelpers (../utils/tb-discord-helpers.js)
 *   Embed builders and Discord send helper.
 * TBDiagnostics (../utils/tb-diagnostics.js)
 *   Self-diagnostics: DB integrity check and live scramble simulation.
 *
 * ─── NOTES ───────────────────────────────────────────────────────
 *
 * - Two independent streak trackers run simultaneously:
 *     winStreakTeam/winStreakCount  — dominant wins (ticket threshold met).
 *     consecutiveWinsTeam/Count    — any consecutive wins regardless of margin.
 *   Either can trigger a scramble. Resets are independent.
 * - ignoredGameModes matches against both gamemode and layerName
 *   (case-insensitive substring). Default: ["Seed", "Jensen"].
 * - enableSeedAutoScramble: scrambles automatically when a Seed round ends. Independent
 *   of streak logic, of enableWinStreakTracking, and of the round outcome (fires on a Seed
 *   round that ends without a winner too, e.g. an admin switching the layer mid-seed).
 *   "!teambalancer off" DOES stop it — that toggle is the admin kill switch and the runtime
 *   way to disarm the trigger. Two further conditions: the Seed layer must be in
 *   ignoredGameModes (take it out and Seed rounds are streak-evaluated instead), and the
 *   round's own layer must have resolved — the lastKnownGoodLayer fallback can be the
 *   previous round's layer, too weak to shuffle teams on.
 * - A round that ends before any layer has resolved since startup (no fallback either), or
 *   with a layer that has neither name nor gamemode ('Unknown'), is not evaluated at all: it
 *   could be a Seed round, so the streak is left unchanged.
 * - useEloForBalance: pulls mu ratings from a running EloTracker instance
 *   at scramble time. Gracefully falls back to pure numerical balance if
 *   EloTracker is absent or the cache is empty.
 * - TEAM_BALANCER_SCRAMBLE_EXECUTED event is emitted before RCON moves fire.
 *   The Switch plugin listens for this to lock team-switching post-scramble.
 * - requireScrambleConfirmation: manual scrambles require !scramble confirm
 *   within scrambleConfirmationTimeout seconds. Auto-scrambles bypass this.
 *
 * ─── COMMANDS ────────────────────────────────────────────────────
 *
 * Public (all players):
 *   !teambalancer                  → View current win streak and status.
 *
 * Admin:
 *   !teambalancer status           → Win streak and plugin status.
 *   !teambalancer diag             → Run self-diagnostics (DB check + live scramble sim).
 *   !teambalancer on               → Enable win streak tracking + seed auto-scramble.
 *   !teambalancer off              → Disable win streak tracking + seed auto-scramble.
 *   !teambalancer export           → Export the round reports JSONL file.
 *   !teambalancer clear            → Clear the round reports log file.
 *   !teambalancer help             → List available commands.
 *
 *   !scramble                      → Manually trigger scramble with countdown (mid-round).
 *   !scramble now                  → Immediate scramble (no countdown, mid-round).
 *   !scramble matchend [seconds]   → Trigger scramble at the end of the current round. Optional: delay after round end
 *                                    (3-120), overrides scrambleAnnouncementDelay for this one scramble.
 *   !scramble dry                  → Dry-run scramble (simulation only).
 *   !scramble confirm              → Confirm a pending scramble request.
 *   !scramble cancel               → Cancel a pending or scheduled scramble.
 *
 * ─── CONFIGURATION ───────────────────────────────────────────────
 *
 * Core:
 *   database                           - Sequelize/SQLite connector.
 *   enableWinStreakTracking             - Enable automatic win streak tracking.
 *   ignoredGameModes                   - Modes/maps excluded from tracking (default: ["Seed", "Jensen"]).
 *   enableSeedAutoScramble             - Auto-scramble at end of Seed. Independent of
 *                                        enableWinStreakTracking; stopped by !teambalancer off.
 *   seedScrambleAnnouncementDelay      - Countdown for that seed scramble only (default: 5, min 3).
 *                                        Separate from scrambleAnnouncementDelay: the window
 *                                        before the map change is much shorter after a Seed round.
 *
 * Win Streak:
 *   maxWinStreak                       - Dominant wins to trigger scramble (default: 2).
 *   maxConsecutiveWinsWithoutThreshold - Any consecutive wins to trigger scramble; 0 = disabled.
 *   minTicketsToCountAsDominantWin     - Ticket threshold for Standard modes (default: 150).
 *   invasionAttackTeamThreshold        - Ticket threshold for Invasion attackers (default: 300).
 *   invasionDefenceTeamThreshold       - Ticket threshold for Invasion defenders (default: 500).
 *   tcDominantThreshold                - Ticket threshold for Territory Control, symmetric
 *                                        (default: null = use minTicketsToCountAsDominantWin).
 *   enableSingleRoundScramble          - Scramble on a single massive margin round.
 *   singleRoundScrambleThreshold       - Ticket margin for single-round trigger (default: 200).
 *   tcSingleRoundScrambleThreshold     - Single-round margin on Territory Control
 *                                        (default: null = use singleRoundScrambleThreshold).
 *
 * Scramble Execution:
 *   scrambleAnnouncementDelay          - Seconds before scramble executes (default: 25).
 *   scramblePercentage                 - Fraction of players to move (default: 0.5).
 *   changeTeamRetryInterval            - RCON retry interval in ms (default: 100).
 *   maxScrambleCompletionTime          - Max execution time in ms (default: 15000).
 *   warnOnSwap                         - RCON warn players when swapped.
 *   requireScrambleConfirmation        - Require !scramble confirm for manual scrambles.
 *   scrambleConfirmationTimeout        - Seconds to wait for confirm (default: 60).
 *
 * Clan Tag Grouping:
 *   enableClanTagGrouping              - Keep same-team clan members together (default: false).
 *   minClanGroupSize                   - Min clan members to group (default: 2).
 *   maxClanGroupSize                   - Max clan members to group (default: 18).
 *   clanTagMaxEditDistance             - Levenshtein distance for merging tags (default: 1).
 *   clanTagCaseSensitive               - Case-sensitive tag matching (default: true).
 *   clanGroupingPullEntireSquads       - Pull non-clan teammates with clan (default: false).
 *   clanTagIgnoreList                  - Clan tags to exclude from grouping (default: []).
 *
 * Messaging:
 *   showWinStreakMessages              - Broadcast win streak updates.
 *   useGenericTeamNamesInBroadcasts    - Use "Team 1/2" instead of faction names.
 *
 * Discord:
 *   discordClient                      - Discord connector name.
 *   discordAdminChannelID              - Channel for admin commands.
 *   discordReportChannelID             - Channel for automated reports (win streaks, scramble plans, errors). Defaults to admin channel if unset.
 *   discordAdminRoleIDs                - Array of Role IDs required for Discord admin commands (empty = all in channel).
 *   mirrorRconBroadcasts               - Mirror RCON broadcasts to Discord.
 *   postScrambleDetails                - Post detailed swap plan to Discord after scramble.
 *                                        Live plans: report channel. Dry runs: admin channel.
 *
 * Advanced:
 *   useEloForBalance                   - Weight scrambles by EloTracker mu ratings.
 *
 * Dev:
 *   devMode                            - Allow commands from any player regardless of admin status.
 *   reportLogPath                      - Path to the JSONL log file for round reports.
 *   enableDatabaseLogging              - If true, round reports are also written to the database in addition to the JSONL log (default: true).
 *   scrambleReportPath                 - Directory for one JSON report per scramble, dry runs included
 *                                        (default: "" = off). Files hold player names and SteamIDs.
 *
 * IMPORTANT: The "database" option specifies which Sequelize connector to use for persistence.
 * Set it to the name of your configured connector (default: "sqlite"). Examples:
 *   - "database": "sqlite"  (uses connectors.sqlite)
 *   - "database": "mysql"   (uses connectors.mysql)
 *   - "database": "postgres" (uses connectors.postgres)
 * The plugin will gracefully degrade if the connector is unavailable.
 *
 * Example SquadJS server config:
 * "connectors": {
 *   "sqlite": { "dialect": "sqlite", "storage": "squad-server.sqlite" },
 *   "mysql": { "dialect": "mysql", "host": "localhost", "user": "squad", "password": "...", "database": "squad_db" },
 *   "discord": { "connector": "discord", "token": "YOUR_BOT_TOKEN" }
 * },
 * {
 *   "plugin": "TeamBalancer",
 *   "enabled": true,
 *   "database": "sqlite",
 *   "enableWinStreakTracking": true,
 *   "ignoredGameModes": ["Seed", "Jensen"],
 *   "enableSeedAutoScramble": true,
 *   "seedScrambleAnnouncementDelay": 5,
 *   "maxWinStreak": 2,
 *   "maxConsecutiveWinsWithoutThreshold": 3,
 *   "enableSingleRoundScramble": true,
 *   "singleRoundScrambleThreshold": 200,
 *   "minTicketsToCountAsDominantWin": 150,
 *   "invasionAttackTeamThreshold": 300,
 *   "invasionDefenceTeamThreshold": 500,
 *   "tcDominantThreshold": null,
 *   "tcSingleRoundScrambleThreshold": null,
 *   "scrambleAnnouncementDelay": 25,
 *   "scramblePercentage": 0.5,
 *   "enableClanTagGrouping": false,
 *   "minClanGroupSize": 2,
 *   "maxClanGroupSize": 18,
 *   "clanTagMaxEditDistance": 1,
 *   "clanTagCaseSensitive": true,
 *   "clanGroupingPullEntireSquads": false,
 *   "clanTagIgnoreList": [],
 *   "changeTeamRetryInterval": 100,
 *   "maxScrambleCompletionTime": 15000,
 *   "showWinStreakMessages": true,
 *   "warnOnSwap": true,
 *   "useGenericTeamNamesInBroadcasts": false,
 *   "requireScrambleConfirmation": true,
 *   "scrambleConfirmationTimeout": 60,
 *   "discordClient": "discord",
 *   "discordAdminChannelID": "",
 *   "discordReportChannelID": "",
 *   "discordAdminRoleIDs": [],
 *   "mirrorRconBroadcasts": true,
 *   "postScrambleDetails": true,
 *   "useEloForBalance": true,
 *   "devMode": false,
 *   "reportLogPath": "team-balancer-reports.jsonl",
 *   "enableDatabaseLogging": true,
 *   "scrambleReportPath": ""
 * }
 *
 * Author:
 * Discord: `real_slacker`
 *
 * ═══════════════════════════════════════════════════════════════
 */


import BasePlugin from './base-plugin.js';
import { DiscordHelpers } from '../utils/tb-discord-helpers.js';
import Scrambler from '../utils/tb-scrambler.js';
import { extractClanGroups } from '../utils/tb-clan-grouping.js';
import SwapExecutor from '../utils/tb-swap-executor.js';
import CommandHandlers, { parseScrambleArgs } from '../utils/tb-commands.js';
import TBDatabase from '../utils/tb-database.js';
import Logger from '../../core/logger.js';
import { TBDiagnostics } from '../utils/tb-diagnostics.js';
import fs from 'fs';
import path from 'path';

export default class TeamBalancer extends BasePlugin {
  static version = '3.2.2';

  static get description() {
    return 'Tracks dominant wins by team ID and scrambles teams if one team wins too many rounds.';
  }

  static get defaultEnabled() {
    return true;
  }

  static get optionsSpecification() {
    return {
      database: {
        required: true,
        connector: 'sequelize',
        description: 'The Sequelize connector for persistent data storage.',
        default: 'sqlite'
      },
      enableWinStreakTracking: {
        default: true,
        type: 'boolean'
      },
      ignoredGameModes: {
        default: ['Seed', 'Jensen'],
        type: 'array',
        description: 'Game modes or map names to ignore for win streak tracking.'
      },
      enableSeedAutoScramble: {
        default: true,
        type: 'boolean',
        description: 'Automatically scramble teams when a Seed match ends.'
      },
      seedScrambleAnnouncementDelay: {
        default: 5,
        type: 'number',
        description: 'Seconds between the seed auto-scramble announcement and its execution (default: 5). Independent from scrambleAnnouncementDelay — a countdown still running at NEW_GAME is discarded and the scramble never happens.'
      },
      maxWinStreak: {
        default: 2,
        type: 'number'
      },      
      maxConsecutiveWinsWithoutThreshold: {
        default: 3,
        type: 'number',
        description: 'Trigger scramble after X consecutive wins, ignoring ticket thresholds. Set to 0 to disable.'
      },
      enableSingleRoundScramble: {
        default: true,
        type: 'boolean'
      },
      singleRoundScrambleThreshold: {
        default: 200,
        type: 'number'
      },
      minTicketsToCountAsDominantWin: {
        default: 150,
        type: 'number'
      },      
      invasionAttackTeamThreshold: {
        default: 300,
        type: 'number'
      },      
      invasionDefenceTeamThreshold: {
        default: 500,
        type: 'number'
      },
      tcDominantThreshold: {
        default: null,
        type: 'number',
        description: 'Ticket margin for a dominant win on Territory Control. null uses minTicketsToCountAsDominantWin. TC is symmetric, so this one number also sets the stomp cutoff (1.5x).'
      },
      tcSingleRoundScrambleThreshold: {
        default: null,
        type: 'number',
        description: 'Single-round scramble margin on Territory Control. null uses singleRoundScrambleThreshold.'
      },
      scrambleAnnouncementDelay: {
        default: 25,
        type: 'number'
      },      
      scramblePercentage: {
        default: 0.5,
        type: 'number'
      },
      enableClanTagGrouping: {
        default: false,
        type: 'boolean',
        description: 'Keep players sharing a clan tag (e.g. [ABC]) together when they are on the same team during a scramble. Forms per-team "virtual squads" so Phase 1 swaps clan members atomically and Phase 3 only breaks them as a last resort. Cross-team clan splits are NOT consolidated by design.'
      },
      minClanGroupSize: {
        default: 2,
        type: 'number',
        description: 'Minimum total members of a clan tag to be considered for grouping. Smaller clans are ignored.'
      },
      maxClanGroupSize: {
        default: 18,
        type: 'number',
        description: 'Maximum total members of a clan tag to be considered for grouping. Larger clans are ignored to avoid distorting balance.'
      },
      clanTagMaxEditDistance: {
        default: 1,
        type: 'number',
        description: 'Max Levenshtein edit distance to merge similar clan tags into one group (e.g. [CLAN] and [CLAM] at distance 1). Set 0 for exact match only.'
      },
      clanTagCaseSensitive: {
        default: false,
        type: 'boolean',
        description: 'When true (default), tags are grouped by the raw extracted prefix verbatim ([CLAN] and [clan] are different). When false, tags are normalized via NFD + a gamer-character lookalike map (λ→a, я→r, ø→o, ß→ss, etc.) + non-alphanumeric strip + uppercase, so case variants and decorative Unicode collapse into one group ([Café]/[CAFE]/[CΛFE] all merge).'
      },
       clanGroupingPullEntireSquads: {
         default: false,
         type: 'boolean',
         description: 'When true, contributing squads merge wholesale into the virtual clan squad — non-clan teammates travel with their clan members. When false (default), only clan members are pulled into the anchor squad and non-clan teammates stay where they are. Only relevant when enableClanTagGrouping is true.'
       },
       clanTagIgnoreList: {
         default: [],
         type: 'array',
         description: 'Clan tags to exclude from clan grouping entirely. Tags are matched after the same normalization used by clanTagCaseSensitive (raw match when true, normalized when false). Example: ["NL", "ADMIN"] to prevent those clans from being kept together during scrambles.'
       },
        changeTeamRetryInterval: {
         default: 100,
         type: 'number'
       },
      maxScrambleCompletionTime: {
        default: 15000,
        type: 'number'
      },      
      showWinStreakMessages: {
        default: true,
        type: 'boolean'
      },      
      warnOnSwap: {
        default: true,
        type: 'boolean'
      },      
      useGenericTeamNamesInBroadcasts: {
        default: false,
        type: 'boolean'
      },      
      discordClient: {
        required: false,
        connector: 'discord',
        description: 'Discord connector for admin commands and event logging.',
        default: 'discord'
      },
      discordAdminChannelID: {
        required: false,
        description: 'Discord channel ID for admin commands. Falls back to discordChannelID if unset.',
        default: ''
      },
      discordReportChannelID: {
        required: false,
        description: 'Discord channel ID for automated reports (win streaks, scramble plans, errors). Defaults to admin channel if unset.',
        default: ''
      },
      discordAdminRoleIDs: {
        required: false,
        type: 'array',
        description: 'List of Discord role IDs that have admin permissions. Leave empty to allow all users in the admin channel.',
        default: []
      },
      mirrorRconBroadcasts: {
        default: true,
        type: 'boolean',
        description: 'Mirror RCON broadcasts to Discord.'
      },
      postScrambleDetails: {
        default: true,
        type: 'boolean',
        description: 'Post detailed scramble swap plans to Discord.'
      },      
      requireScrambleConfirmation: {
        default: true,
        type: 'boolean',
        description: 'Require !scramble confirm before executing a scramble.'
      },
      scrambleConfirmationTimeout: {
        default: 60,
        type: 'number',
        description: 'Time in seconds to wait for scramble confirmation.'
      },
      useEloForBalance: {
        default: true,
        type: 'boolean',
        description: 'Use EloTracker ratings to influence team balance during scrambles. Requires EloTracker plugin to be active.'
      },
      devMode: {
        default: false,
        type: 'boolean'
      },
       reportLogPath: {
         default: 'team-balancer-reports.jsonl',
         type: 'string',
         description: 'Path to a JSONL file where round reports will be logged.'
       },
       enableDatabaseLogging: {
         required: false,
         default: true,
         type: 'boolean',
         description: 'If true, round reports are also written to the database in addition to the JSONL log.'
       },
       scrambleReportPath: {
         required: false,
         default: '',
         type: 'string',
         description: 'Directory for one JSON report per scramble (plan, execution results, roster before the scramble), dry runs included. Empty (the default) disables it. Opt in only knowingly: the files hold player names and SteamIDs and are never rotated. Relative to the SquadJS working directory.'
       }
     };
   }

  validateOptions() {
    // Backwards compatibility for older configs
    if (!this.options.discordAdminChannelID && this.options.discordChannelID) {
      this.options.discordAdminChannelID = this.options.discordChannelID;
    }
    if (!this.options.discordReportChannelID) {
      this.options.discordReportChannelID = this.options.discordAdminChannelID;
    }
    if ((!this.options.discordAdminRoleIDs || this.options.discordAdminRoleIDs.length === 0) && this.options.discordAdminRoleID) {
      this.options.discordAdminRoleIDs = [this.options.discordAdminRoleID];
    }

    if (this.options.scrambleAnnouncementDelay < 10) {
      Logger.verbose('TeamBalancer', 1, `scrambleAnnouncementDelay (${this.options.scrambleAnnouncementDelay}s) too low. Enforcing minimum 10 seconds.`);
      this.options.scrambleAnnouncementDelay = 10;
    }
    // Its own floor, well below the global 10s: the whole point of the option is that a Seed
    // round's post-round window is shorter than that minimum. 3s still leaves the announcement
    // time to reach players before the swaps start.
    if (this.options.seedScrambleAnnouncementDelay < 3) {
      Logger.verbose('TeamBalancer', 1, `seedScrambleAnnouncementDelay (${this.options.seedScrambleAnnouncementDelay}s) too low. Enforcing minimum 3 seconds.`);
      this.options.seedScrambleAnnouncementDelay = 3;
    }
    if (this.options.changeTeamRetryInterval < 50) {
      Logger.verbose('TeamBalancer', 1, `changeTeamRetryInterval (${this.options.changeTeamRetryInterval}ms) too low. Enforcing minimum 50ms.`);
      this.options.changeTeamRetryInterval = 50;
    }
    if (this.options.maxScrambleCompletionTime < 5000) {
      Logger.verbose('TeamBalancer', 1, `maxScrambleCompletionTime (${this.options.maxScrambleCompletionTime}ms) too low. Enforcing minimum 5000ms.`);
      this.options.maxScrambleCompletionTime = 5000;
    }
    if (this.options.scramblePercentage < 0.0 || this.options.scramblePercentage > 1.0) {
      Logger.verbose('TeamBalancer', 1, `scramblePercentage (${this.options.scramblePercentage}) is outside the valid range (0.0 to 1.0). Enforcing 0.5.`);
      this.options.scramblePercentage = 0.5;
    }
    if (this.options.singleRoundScrambleThreshold <= this.options.minTicketsToCountAsDominantWin) {
      const newThreshold = this.options.minTicketsToCountAsDominantWin + 50;
      Logger.verbose('TeamBalancer', 1, `singleRoundScrambleThreshold (${this.options.singleRoundScrambleThreshold}) must be greater than minTicketsToCountAsDominantWin (${this.options.minTicketsToCountAsDominantWin}). Enforcing ${newThreshold}.`);
      this.options.singleRoundScrambleThreshold = newThreshold;
    }
    // Same rule for Territory Control, on the values a TC round actually uses (null = standard).
    const tcDominant = this.options.tcDominantThreshold ?? this.options.minTicketsToCountAsDominantWin;
    const tcSingle = this.options.tcSingleRoundScrambleThreshold ?? this.options.singleRoundScrambleThreshold;
    if (tcSingle <= tcDominant) {
      Logger.verbose('TeamBalancer', 1, `Territory Control single-round threshold (${tcSingle}) must be greater than the TC dominant threshold (${tcDominant}). Enforcing ${tcDominant + 50}.`);
      this.options.tcSingleRoundScrambleThreshold = tcDominant + 50;
    }
  }

  constructor(server, options, connectors) {
    super(server, options, connectors);

    CommandHandlers.register(this);

    // Initialize executor immediately so commands (like status) can access pendingPlayerMoves without crashing
    this.swapExecutor = new SwapExecutor(this.server, this.options, this.RconMessages, this);
    this.db = new TBDatabase(this.server, this.options, connectors);
    this.winStreakTeam = null;
    this.winStreakCount = 0;
    this.consecutiveWinsTeam = null;
    this.consecutiveWinsCount = 0;
    this.lastSyncTimestamp = null;
    this.manuallyDisabled = false;
    this._roundEndInFlight = false;
    this.scrambleConfirmation = null;
    this.ready = false;

    this._isMounted = false;
    this._scramblePending = false;
    // "!scramble matchend" arm. Persisted to the DB (see _setScrambleArm), stamped with the round's
    // server.matchStartTime, so it survives a SquadJS restart mid-round: restored in mount(), and in
    // onRoundEnded it fires only if the current round's start is within tolerance of the stamp — a
    // restart that crosses a round boundary discards the stale arm instead of scrambling the wrong round.
    this._scrambleOnRoundEnd = false;
    this._scrambleOnRoundEndBy = null; // { steamID, name, matchStartTime } — arming admin + round fingerprint, for the gate + discard notices
    this._scrambleTimeout = null;
    this._scrambleCountdownTimeout = null;
    this._flippedAfterScramble = false;
    this.lastScrambleTime = null;

    this._scrambleInProgress = false;
    this.lastKnownGoodLayer = null;
    this.listeners = {};
    this.listeners.onRoundEnded = this.onRoundEnded.bind(this);
    this.listeners.onNewGame = this.onNewGame.bind(this);
    this.listeners.onLayerInfoUpdated = this.onLayerInfoUpdated.bind(this);
    this.listeners.onServerInfoUpdated = this.onServerInfoUpdated.bind(this);
    this.listeners.onChatCommand = this.onChatCommand.bind(this);
    this.listeners.onScrambleCommand = this.onScrambleCommand.bind(this);
    this.listeners.onChatMessage = this.onChatMessage.bind(this);
    this.listeners.onDiscordMessage = this.onDiscordMessage.bind(this);
    this.discordChannel = null;
    this.discordReportChannel = null;
    
     this._gameInfoPollingInterval = null;
     this._abbreviationPollStartTimeout = null;
     this.gameModeCached = null;
     this.layerNameCached = null;
     this.cachedAbbreviations = {};
  }

  // Single funnel for arming/disarming the "!scramble matchend" state: updates the in-memory
  // flags AND persists to the DB so the arm survives a restart. Pass { steamID, name, delaySeconds }
  // to arm (delaySeconds: one-time delay override or null), or null to disarm. Persistence is
  // best-effort (a DB failure is logged, not thrown) so the in-memory behaviour is never blocked
  // by the database.
  async _setScrambleArm(armedBy) {
    if (armedBy) {
      // Stamp the arm with the current round's start time. onRoundEnded uses it to detect an arm that
      // a restart carried into a LATER round and discard it instead of scrambling the wrong round.
      armedBy = { ...armedBy, matchStartTime: this.server.matchStartTime?.getTime() ?? null };
    }
    this._scrambleOnRoundEnd = !!armedBy;
    this._scrambleOnRoundEndBy = armedBy;
    try {
      await this.db.saveScrambleArm(armedBy);
    } catch (err) {
      Logger.verbose('TeamBalancer', 1, `[DB] Failed to persist scramble arm: ${err.message}`);
    }
  }

  // Tell the arming admin (RCON warn) and Discord that their scheduled match-end scramble was dropped.
  // `reason` completes "…was discarded because <reason>." — keep it a fragment, no trailing period.
  async _notifyScrambleDiscarded(armedBy, reason) {
    if (armedBy?.steamID) {
      try {
        await this.server.rcon.warn(armedBy.steamID, `${this.RconMessages.prefix} Your scheduled end-of-round scramble was discarded because ${reason}. Re-issue "!scramble matchend" during the round if still needed.`);
      } catch (err) {
        Logger.verbose('TeamBalancer', 1, `Failed to warn admin about discarded match-end scramble: ${err.message}`);
      }
    }
    if (this.discordChannel) {
      DiscordHelpers.sendDiscordMessage(this.discordChannel, {
        content: `⚠️ Scheduled end-of-round scramble (armed by **${armedBy?.name || 'unknown'}**) was discarded — ${reason}.`
      });
    }
  }

  isIgnoredMatch() {
    const gameMode = this.gameModeCached?.toLowerCase() || '';
    const layerName = this.layerNameCached?.toLowerCase() || '';
    return this.options.ignoredGameModes.some(m => {
      const mode = m.toLowerCase();
      return gameMode.includes(mode) || layerName.includes(mode);
    });
  }

  isSeedMatch() {
    const gameMode = this.gameModeCached?.toLowerCase() || '';
    const layerName = this.layerNameCached?.toLowerCase() || '';
    return gameMode.includes('seed') || layerName.includes('seed');
  }

  /**
   * Whether a Seed round would count as an ignored mode — the second half of the auto-scramble
   * trigger, answered from the config alone so the status surfaces can be evaluated outside a
   * round. Probes the gamemode string "seed" with the same lowercase-substring rule
   * isIgnoredMatch() uses.
   * Deliberately config-only, so it reports conservatively in one corner case: an entry that
   * matches the LAYER rather than the mode (ignoredGameModes ["Logar"] on Logar_Seed_v1) does arm
   * the trigger but is not visible here. Under-reporting one map beats the previous behaviour of
   * claiming "armed" on every surface for a configuration where nothing can fire.
   */
  seedRoundIsIgnored() {
    return this.options.ignoredGameModes.some(m => 'seed'.includes(m.toLowerCase()));
  }

  /**
   * Suffix for the "!teambalancer off" confirmations. The toggle stops the seed auto-scramble
   * along with streak tracking, so a bare "Win streak tracking disabled." under-reports what the
   * admin just did. One wording, so the confirmations can't drift apart.
   * Only used where there is no room for a full line: the status and diag surfaces render
   * seedAutoScrambleStatus() as their own field instead, and appending both duplicates it.
   * Not appended to player broadcasts either: it is admin-only detail.
   */
  seedScrambleOffNote() {
    // An already-ticking countdown is NOT stopped by the toggle — cancelPendingScramble is the
    // only thing that reaches it. Warn about that first and name the command that works: an admin
    // types "off" precisely to head off a scramble they can see coming, and telling them it
    // stopped would send them away from the one thing that would have. Not seed-specific on
    // purpose — the countdown could equally be a streak scramble, and the advice is the same.
    if (this._scramblePending || this._scrambleInProgress) {
      return ' | A scramble countdown is already running — use !scramble cancel to stop it';
    }
    // Guarded on the config option alone, deliberately. seedRoundIsIgnored() is a config-only
    // probe that misses layer-name matches (ignoredGameModes ["Logar"] on Logar_Seed_v1), where
    // the trigger really was armed and this command really did disarm it — staying silent there
    // hides a live behaviour change. The wording holds either way: "off while disabled" is true
    // whether or not the trigger could have fired on this configuration.
    return this.options.enableSeedAutoScramble ? ' | Seed auto-scramble is off too while disabled' : '';
  }

  /**
   * Full confirmation text for "!teambalancer on" — the mirror of seedScrambleOffNote().
   * Not a bare literal for two reasons: "Win streak tracking enabled." is false on a server
   * running enableWinStreakTracking: false (the toggle clears the manual disable, it does not
   * override the config flag), and "on" re-arms the seed trigger, which is a real side effect an
   * admin should not have to discover from the next round's broadcast.
   */
  enableConfirmationText() {
    const base = this.options.enableWinStreakTracking
      ? 'Win streak tracking enabled.'
      : 'Plugin enabled — win streak tracking stays off in config.';
    return `${base}${this.options.enableSeedAutoScramble ? ' | Seed auto-scramble re-armed' : ''}`;
  }

  /**
   * Seed auto-scramble state as one line, for the status and diag surfaces.
   * Config blockers are reported BEFORE the manual toggle: both of them need a config edit plus a
   * restart, and naming the runtime-fixable reason first sends an admin to "!teambalancer on" for
   * a trigger that will still not fire afterwards.
   */
  seedAutoScrambleStatus() {
    if (!this.options.enableSeedAutoScramble) return 'OFF (config)';
    if (!this.seedRoundIsIgnored()) return 'OFF (Seed not in ignoredGameModes)';
    if (this.manuallyDisabled) return 'OFF (plugin disabled)';
    return 'ON (at Seed round end)';
  }

  async mount() {
    if (this._isMounted) {
      Logger.verbose('TeamBalancer', 1, 'Plugin already mounted, skipping duplicate mount attempt.');
      return;
    }
    this.ready = false;
    Logger.verbose('TeamBalancer', 4, 'Mounting plugin and adding listeners.');
    this.validateOptions();
    
    if (this.options.devMode) {
      Logger.verbose('TeamBalancer', 1, '⚠️ CRITICAL SECURITY WARNING: devMode is enabled in configuration! This allows ANY player to execute admin commands. This should never be enabled in a production environment.');
    }

    try {
      const dbState = await this.db.initDB();
      if (dbState && !dbState.isStale) {
        this.winStreakTeam = dbState.winStreakTeam;
        this.winStreakCount = dbState.winStreakCount;
        this.consecutiveWinsTeam = dbState.consecutiveWinsTeam;
        this.consecutiveWinsCount = dbState.consecutiveWinsCount;
        this.lastSyncTimestamp = dbState.lastSyncTimestamp;
        this.lastScrambleTime = dbState.lastScrambleTime;
        this.manuallyDisabled = dbState.manuallyDisabled || false;
        if (dbState.scrambleOnRoundEndBy) {
          this._scrambleOnRoundEnd = true;
          this._scrambleOnRoundEndBy = dbState.scrambleOnRoundEndBy;
          Logger.verbose('TeamBalancer', 2, `[DB] Restored armed match-end scramble (by ${this._scrambleOnRoundEndBy.name || 'unknown'}).`);
        }
        Logger.verbose('TeamBalancer', 4, `[DB] Restored state: team=${this.winStreakTeam}, count=${this.winStreakCount}, manuallyDisabled=${this.manuallyDisabled}`);
      } else if (dbState) {
        Logger.verbose('TeamBalancer', 4, '[DB] State stale; resetting.');
        this.lastScrambleTime = dbState.lastScrambleTime;
        this.manuallyDisabled = dbState.manuallyDisabled || false;
        await this.db.saveState(null, 0);
      }
    } catch (err) {
      Logger.verbose('TeamBalancer', 1, `[DB] mount/initDB failed: ${err.message}`);
    }

    if (this.options.discordClient) {
      if (this.options.discordAdminChannelID) {
        try {
          this.discordChannel = await this.options.discordClient.channels.fetch(this.options.discordAdminChannelID);
          Logger.verbose('TeamBalancer', 2, `Discord admin channel connected: ${this.discordChannel.name}`);
          this.options.discordClient.on('message', this.listeners.onDiscordMessage);
        } catch (err) {
          Logger.verbose('TeamBalancer', 1, `Failed to fetch Discord admin channel: ${err.message}`);
        }
      }
      
      if (this.options.discordReportChannelID) {
        try {
          this.discordReportChannel = await this.options.discordClient.channels.fetch(this.options.discordReportChannelID);
          Logger.verbose('TeamBalancer', 2, `Discord report channel connected: ${this.discordReportChannel.name}`);
        } catch (err) {
          Logger.verbose('TeamBalancer', 1, `Failed to fetch Discord report channel: ${err.message}`);
        }
      }
    }

    const listenerCounts = {
      ROUND_ENDED: this.server.listenerCount('ROUND_ENDED'),
      NEW_GAME: this.server.listenerCount('NEW_GAME'),
      UPDATED_LAYER_INFORMATION: this.server.listenerCount('UPDATED_LAYER_INFORMATION'),
      UPDATED_SERVER_INFORMATION: this.server.listenerCount('UPDATED_SERVER_INFORMATION'),
      'CHAT_COMMAND:teambalancer': this.server.listenerCount('CHAT_COMMAND:teambalancer'),
      'CHAT_COMMAND:scramble': this.server.listenerCount('CHAT_COMMAND:scramble'),
      CHAT_MESSAGE: this.server.listenerCount('CHAT_MESSAGE')
    };
    Logger.verbose('TeamBalancer', 4, `Listener counts before registration: ${JSON.stringify(listenerCounts)}`);

    this.server.on('ROUND_ENDED', this.listeners.onRoundEnded);
    this.server.on('NEW_GAME', this.listeners.onNewGame);
    this.server.on('UPDATED_LAYER_INFORMATION', this.listeners.onLayerInfoUpdated);
    this.server.on('UPDATED_SERVER_INFORMATION', this.listeners.onServerInfoUpdated);
    this.server.on('CHAT_COMMAND:teambalancer', this.listeners.onChatCommand);
    this.server.on('CHAT_COMMAND:scramble', this.listeners.onScrambleCommand);
    this.server.on('CHAT_MESSAGE', this.listeners.onChatMessage);

    const currentLayer = this.server.currentLayer;
    if (currentLayer?.gamemode) {
      this.gameModeCached = currentLayer.gamemode;
      this.layerNameCached = currentLayer.name;
      this.lastKnownGoodLayer = { gamemode: currentLayer.gamemode, name: currentLayer.name };
      Logger.verbose('TeamBalancer', 4, `[mount] Found existing layer, setting cached layer info: ${currentLayer.gamemode} / ${currentLayer.name}`);
    } else {
      this.startPollingGameInfo();
    }
    
    this.startPollingTeamAbbreviations();
    this._isMounted = true;
    this.ready = true;

    if (this.options.useEloForBalance) {
      Logger.verbose('TeamBalancer', 2, '[TeamBalancer] EloTracker integration enabled. ELO data will be fetched on scramble.');
    } else {
      Logger.verbose('TeamBalancer', 2, '[TeamBalancer] Use EloTracker disabled. Scrambling without ELO data.');
    }
    
    Logger.verbose('TeamBalancer', 2, '[TeamBalancer] Plugin is now fully ready.');
  }

  async unmount() {
    if (!this._isMounted) {
      Logger.verbose('TeamBalancer', 1, 'Plugin not mounted, skipping unmount.');
      return;
    }
    Logger.verbose('TeamBalancer', 4, 'Unmounting plugin and removing listeners.');
    this.server.removeListener('ROUND_ENDED', this.listeners.onRoundEnded);
    this.server.removeListener('NEW_GAME', this.listeners.onNewGame);
    this.server.removeListener('UPDATED_LAYER_INFORMATION', this.listeners.onLayerInfoUpdated);
    this.server.removeListener('UPDATED_SERVER_INFORMATION', this.listeners.onServerInfoUpdated);
    this.server.removeListener('CHAT_COMMAND:teambalancer', this.listeners.onChatCommand);
    this.server.removeListener('CHAT_COMMAND:scramble', this.listeners.onScrambleCommand);
    this.server.removeListener('CHAT_MESSAGE', this.listeners.onChatMessage);

    if (this.options.discordClient && this.listeners.onDiscordMessage) {
      this.options.discordClient.removeListener('message', this.listeners.onDiscordMessage);
    }

    if (this._scrambleTimeout) clearTimeout(this._scrambleTimeout);
    // Clears the countdown handle AND _scramblePending together — without the flag reset a reload
    // mid-countdown would leave it latched and every later trigger would refuse silently.
    this._clearPendingScrambleCountdown();
    this.cleanupScrambleTracking();
    this._stopPolling();
    this._scrambleInProgress = false;
    this._scrambleOnRoundEnd = false;
    this.ready = false;
    this._isMounted = false;
  }

  // ╔═══════════════════════════════════════╗
  // ║          POLLING MECHANISMS           ║
  // ╚═══════════════════════════════════════╝

  inferGameMode(layerName) {
    if (!layerName) return 'Unknown';
    const name = layerName.toLowerCase();
    if (name.includes('seed')) return 'Seed';
    if (name.includes('invasion')) return 'Invasion';
    if (name.includes('raas')) return 'RAAS';
    if (name.includes('aas')) return 'AAS';
    if (name.includes('tc')) return 'TC';
    if (name.includes('skirmish')) return 'Skirmish';
    if (name.includes('insurgency')) return 'Insurgency';
    if (name.includes('destruction')) return 'Destruction';
    if (name.includes('jensen')) return 'Jensen';
    return 'Unknown';
  }

  async resolveLayerInfo(layerData, source = 'Unknown') {
    let layer = layerData;
    if (layer instanceof Promise) {
      try {
        layer = await layer;
      } catch (err) {
        Logger.verbose('TeamBalancer', 1, `[${source}] Failed to resolve layer promise: ${err.message}`);
        layer = null;
      }
    }
    
    if (!layer) {
      Logger.verbose('TeamBalancer', 3, `[${source}] Layer object is completely null or undefined.`);
      return false;
    }
    
    let gamemode = 'Unknown';
    let name = 'Unknown';

    if (typeof layer === 'string') {
      name = layer;
      gamemode = this.inferGameMode(name);
      Logger.verbose('TeamBalancer', 4, `[${source}] Layer is a string ("${layer}"), inferred gamemode: ${gamemode}.`);
    } else if (typeof layer === 'object') {
      name = layer.name || layer.layer || 'Unknown';
      gamemode = layer.gamemode || this.inferGameMode(name);
      if (gamemode === 'Unknown' || name === 'Unknown') {
         Logger.verbose('TeamBalancer', 4, `[${source}] Layer object missing properties: ${JSON.stringify(layer)}`);
      }
    }

    this.gameModeCached = gamemode;
    this.layerNameCached = name;
    this.lastKnownGoodLayer = { gamemode, name };
    Logger.verbose('TeamBalancer', 4, `[${source}] Layer info updated: ${gamemode} / ${name}`);
    return true;
  }

  async onLayerInfoUpdated() {
    try {
      const resolved = await this.resolveLayerInfo(this.server.currentLayer, 'onLayerInfoUpdated');
      if (resolved && this._gameInfoPollingInterval) {
        clearInterval(this._gameInfoPollingInterval);
        this._gameInfoPollingInterval = null;
        Logger.verbose('TeamBalancer', 4, 'Game info polling stopped (layer info updated).');
      }
    } catch (err) {
      Logger.verbose('TeamBalancer', 4, `Error in onLayerInfoUpdated: ${err.message}`);
    }
  }

  async onServerInfoUpdated(info) {
    try {
      if (info && info.currentLayer) {
        const incomingName = typeof info.currentLayer === 'string'
          ? info.currentLayer
          : info.currentLayer?.name;

        if (this.lastKnownGoodLayer?.name === incomingName) return;

        const resolved = await this.resolveLayerInfo(info.currentLayer, 'onServerInfoUpdated');
        if (resolved && this._gameInfoPollingInterval) {
          clearInterval(this._gameInfoPollingInterval);
          this._gameInfoPollingInterval = null;
          Logger.verbose('TeamBalancer', 4, 'Game info polling stopped (server info updated).');
        }
      }
    } catch (err) {
      Logger.verbose('TeamBalancer', 4, `Error in onServerInfoUpdated: ${err.message}`);
    }
  }

  async startPollingGameInfo() {
    Logger.verbose('TeamBalancer', 4, 'Starting game info polling.');

    const pollGameInfo = async () => {
      // Guard: already resolved via onServerInfoUpdated during the initial await
      if (this.gameModeCached && this.gameModeCached !== 'Unknown') {
        if (this._gameInfoPollingInterval) {
          clearInterval(this._gameInfoPollingInterval);
          this._gameInfoPollingInterval = null;
          Logger.verbose('TeamBalancer', 4, 'Game info polling stopped (resolved externally).');
        }
        return;
      }
      try {
        const resolved = await this.resolveLayerInfo(this.server.currentLayer, 'startPollingGameInfo');
        if (resolved && this._gameInfoPollingInterval) {
          clearInterval(this._gameInfoPollingInterval);
          this._gameInfoPollingInterval = null;
          Logger.verbose('TeamBalancer', 4, 'Game info polling stopped.');
        } else if (!resolved) {
          Logger.verbose('TeamBalancer', 4, 'Game info not yet available. Retrying...');
        }
      } catch (err) {
        Logger.verbose('TeamBalancer', 4, `Error during game info polling: ${err.message}`);
      }
    };

    await pollGameInfo();

    // Race condition guard: onServerInfoUpdated may have resolved during the above await
    if (this.gameModeCached && this.gameModeCached !== 'Unknown') return;

    this._gameInfoPollingInterval = setInterval(pollGameInfo, 10000);
  }

  stopPollingGameInfo() {
    if (this._gameInfoPollingInterval) {
      Logger.verbose('TeamBalancer', 4, 'Stopping game info polling.');
      clearInterval(this._gameInfoPollingInterval);
      this._gameInfoPollingInterval = null;
    }
  }

  getTeamName(teamID) {
    if (this.options.useGenericTeamNamesInBroadcasts) {
      return `Team ${teamID}`;
    }
    return this.cachedAbbreviations[teamID] || `Team ${teamID}`;
  }

  startPollingTeamAbbreviations() {
    Logger.verbose('TeamBalancer', 4, 'Starting team abbreviation polling.');
    this.stopPollingTeamAbbreviations();
    this._teamAbbreviationPollingInterval = setInterval(() => this.pollTeamAbbreviations(), 5000);
  }

  stopPollingTeamAbbreviations() {
    if (this._teamAbbreviationPollingInterval) {
      Logger.verbose('TeamBalancer', 4, 'Stopping team abbreviation polling.');
      clearInterval(this._teamAbbreviationPollingInterval);
      this._teamAbbreviationPollingInterval = null;
    }
  }

  /**
   * Parses a ROUND_ENDED payload into the round report and hands the values back to the caller.
   * Runs once per round, before any early-returning path, so an armed match-end scramble and a
   * seed auto-scramble log the same winner/ticket data the win-streak path does. Each field is
   * written only when it parsed; the returned values may be NaN, which callers that need a
   * complete outcome check for themselves.
   */
  _parseRoundOutcome(data, roundReport) {
    const winnerID = parseInt(data?.winner?.team);
    const winnerTickets = parseInt(data?.winner?.tickets);
    const loserTickets = parseInt(data?.loser?.tickets);
    const margin = winnerTickets - loserTickets;

    if (!isNaN(winnerTickets) && !isNaN(loserTickets)) {
      roundReport.winnerTickets = winnerTickets;
      roundReport.loserTickets = loserTickets;
      roundReport.ticketMargin = margin;
    }

    let winnerName = null;
    let loserName = null;
    if (!isNaN(winnerID)) {
      winnerName = (this.options.useGenericTeamNamesInBroadcasts ? `Team ${winnerID}` : this.getTeamName(winnerID)) || `Team ${winnerID}`;
      loserName = (this.options.useGenericTeamNamesInBroadcasts ? `Team ${3 - winnerID}` : this.getTeamName(3 - winnerID)) || `Team ${3 - winnerID}`;
      roundReport.winnerName = winnerName;
      roundReport.loserName = loserName;
    }

    return { winnerID, winnerTickets, loserTickets, margin, winnerName, loserName };
  }

  /**
   * Substitutes the last layer that resolved when this round's own layer never did.
   * lastKnownGoodLayer is not cleared by onNewGame, so the substitute can be the PREVIOUS round's
   * layer — good enough to guess ticket thresholds and label the report, too weak to decide on a
   * team shuffle. Hence it runs only on the paths that need it, never before the seed decision.
   */
  _applyLayerFallback(roundReport) {
    if (this.gameModeCached !== null || this.layerNameCached !== null || this.lastKnownGoodLayer === null) return;
    Logger.verbose('TeamBalancer', 2, `[TeamBalancer] Warning: Layer info missing at round end. Using fallback lastKnownGoodLayer (${this.lastKnownGoodLayer.gamemode} / ${this.lastKnownGoodLayer.name})`);
    this.gameModeCached = this.lastKnownGoodLayer.gamemode;
    this.layerNameCached = this.lastKnownGoodLayer.name;
    roundReport.gameMode = this.gameModeCached;
    roundReport.layerName = this.layerNameCached;
    // Provenance for the JSONL log: otherwise a round skipped because the layer was unknown is
    // indistinguishable from one where the trigger was simply switched off.
    roundReport.layerFallback = true;
  }

  /**
   * Stops both pollers and cancels the delayed abbreviation-poll start. Idempotent — every
   * round-end path and unmount call it, so teardown lives in one place instead of four copies.
   */
  _stopPolling() {
    this.stopPollingGameInfo();
    this.stopPollingTeamAbbreviations();
    if (this._abbreviationPollStartTimeout) clearTimeout(this._abbreviationPollStartTimeout);
  }

  pollTeamAbbreviations() {
    Logger.verbose('TeamBalancer', 4, 'Running periodic team abbreviation poll.');
    const newAbbreviations = this.extractTeamAbbreviationsFromRoles();

    if (Object.keys(newAbbreviations).length > 0) {
      this.cachedAbbreviations = Object.assign({}, this.cachedAbbreviations, newAbbreviations);
      Logger.verbose('TeamBalancer', 4, `Updated cached abbreviations: ${JSON.stringify(this.cachedAbbreviations)}`);
    }

    const hasBothTeams = Object.keys(this.cachedAbbreviations).length === 2;

    if (hasBothTeams) {
      Logger.verbose('TeamBalancer', 4, `Polling successful! Cached abbreviations: ${JSON.stringify(this.cachedAbbreviations)}`);
      this.stopPollingTeamAbbreviations();
    }
  }

  extractTeamAbbreviationsFromRoles() {
    Logger.verbose('TeamBalancer', 4, 'extractTeamAbbreviationsFromRoles: Starting extraction from player roles.');
    const abbreviations = {};
    for (const player of this.server.players) {
      const teamID = player.teamID;
      if (!teamID) {
        Logger.verbose('TeamBalancer', 4, `extractTeamAbbreviationsFromRoles: Skipping player ${player.name} with no teamID.`);
        continue;
      }

      if (abbreviations[teamID]) {
        Logger.verbose('TeamBalancer', 4, `extractTeamAbbreviationsFromRoles: Skipping player ${player.name}, abbreviation for Team ${teamID} already found.`);
        continue;
      }

      const role = player.roles?.[0] || player.role; // Check for player.role as fallback
      if (role) {        
        const match = role.match(/^([A-Z]{2,6})_/);
        if (match) {
          Logger.verbose('TeamBalancer', 4, `extractTeamAbbreviationsFromRoles: Found abbreviation ${match[1]} for Team ${teamID} from role ${role}.`);
          abbreviations[teamID] = match[1];
        } else {
          Logger.verbose('TeamBalancer', 4, `extractTeamAbbreviationsFromRoles: No abbreviation found in role ${role} for player ${player.name}.`);
        }
      } else {
        Logger.verbose('TeamBalancer', 4, `extractTeamAbbreviationsFromRoles: No role found for player ${player.name}.`);
      }
    }
    Logger.verbose('TeamBalancer', 4, `extractTeamAbbreviationsFromRoles: Finished extraction. Result: ${JSON.stringify(abbreviations)}`);
    return abbreviations;
  }

  
  // ╔═══════════════════════════════════════╗
  // ║          COMMAND HANDLERS             ║
  // ╚═══════════════════════════════════════╝

  async onDiscordMessage(message) {
    if (!this.ready) return;
    if (message.author.bot) return;
    if (message.channel.id !== this.options.discordAdminChannelID) return;

    const content = message.content.trim();
    if (!content.startsWith('!teambalancer') && !content.startsWith('!scramble')) return;

    if (!this.checkDiscordAdminPermission(message.member)) {
      await message.reply('❌ You do not have permission to use this command.');
      return;
    }

    if (content.startsWith('!teambalancer')) {
      await this.handleDiscordTeamBalancerCommand(message);
    } else if (content.startsWith('!scramble')) {
      await this.handleDiscordScrambleCommand(message);
    }
  }

  checkDiscordAdminPermission(member) {
    if (!this.options.discordAdminRoleIDs || this.options.discordAdminRoleIDs.length === 0) return true;
    return this.options.discordAdminRoleIDs.some(roleID => member.roles.cache.has(roleID));
  }

  async handleDiscordTeamBalancerCommand(message) {
    const args = message.content.replace(/^!teambalancer\s*/i, '').trim().split(/\s+/);
    const subcommand = args[0]?.toLowerCase();

    switch (subcommand) {
      case 'status':
        DiscordHelpers.sendDiscordMessage(message.channel, { embeds: [DiscordHelpers.buildStatusEmbed(this)] });
        break;
      case 'diag': {
        await message.channel.send('🔄 Running diagnostics... please wait.');
        const diagnostics = new TBDiagnostics(this);
        const results = await diagnostics.runAll();

        const dbTest = await this.db.runConcurrencyTest();
        
        // Insert concurrency result after connectivity result
        const connIndex = results.findIndex(r => r.name === 'DB Connectivity');
        const insertIndex = connIndex >= 0 ? connIndex + 1 : results.length;
        
        results.splice(insertIndex, 0, {
          name: 'DB Concurrency',
          pass: dbTest.success,
          message: dbTest.message
        });

        const embeds = DiscordHelpers.buildDiagEmbeds(this, results);
        for (const embed of embeds) {
          await DiscordHelpers.sendDiscordMessage(message.channel, { embeds: [embed] });
        }

        break;
      }
      case 'on':
      case 'off':
        await this.discordCommandToggle(message, subcommand);
        break;
      case 'export':
        await this.discordCommandExport(message);
        break;
      case 'clear':
        await this.discordCommandClear(message);
        break;
      case 'help': {
        const helpEmbed = {
          color: 0x3498db,
          title: '📚 TeamBalancer Command Reference',
          description: 'Available commands for Discord admins:',
          fields: [
            { name: 'Plugin Commands', value: '`!teambalancer status` - Show current state & win streak\n' +
              '`!teambalancer diag` - Run diagnostics & dry run\n' +
              '`!teambalancer on` - Enable win streak tracking + seed auto-scramble\n' +
              '`!teambalancer off` - Disable win streak tracking + seed auto-scramble\n' +
              '`!teambalancer export` - Export the round reports JSONL file\n' +
              '`!teambalancer clear` - Clear the round reports log file' },
            { name: 'Scramble Commands', value: '`!scramble` - Trigger scramble (with countdown, mid-round)\n' +
              '`!scramble now` - Trigger immediate scramble (mid-round)\n' +
              '`!scramble matchend [seconds]` - Trigger scramble at the end of the current round (optional: delay after round end)\n' +
              '`!scramble dry` - Run simulation (dry run)\n' +
              '`!scramble cancel` - Cancel a pending or scheduled scramble' }
          ]
        };
        DiscordHelpers.sendDiscordMessage(message.channel, { embeds: [helpEmbed] });
        break;
      }
      default:
        await message.reply('Invalid command. Use: `status`, `diag`, `on`, `off`, `export`, `clear`, `help` or `!scramble <now|dry|matchend [seconds]|cancel>`.');
    }
  }

  async discordCommandExport(message) {
    try {
      const logPath = path.resolve(process.cwd(), this.options.reportLogPath || 'team-balancer-reports.jsonl');
      await fs.promises.access(logPath);
      await message.reply({
        content: '📄 Here is the TeamBalancer round reports export:',
        files: [{ attachment: logPath, name: 'team-balancer-reports.jsonl' }]
      });
    } catch (err) {
      await message.reply('❌ The round reports log file does not exist yet or cannot be accessed.');
    }
  }

  async discordCommandClear(message) {
    try {
      const logPath = path.resolve(process.cwd(), this.options.reportLogPath || 'team-balancer-reports.jsonl');
      await fs.promises.writeFile(logPath, '');
      await message.reply('✅ The round reports log file has been cleared.');
    } catch (err) {
      await message.reply(`❌ Failed to clear the round reports log file: ${err.message}`);
    }
  }

  async handleDiscordScrambleCommand(message) {
    let args = message.content.replace(/^!scramble\s*/i, '').trim().toLowerCase().split(/\s+/).filter(a => a);

    // Reject typos BEFORE touching scrambleConfirmation: an unknown arg used to fall through to the
    // bare-"!scramble" path (live mid-round countdown) and overwrite a pending "matchend" confirmation.
    const { error } = parseScrambleArgs(args);
    if (error) {
      // The error echoes user input, which must not ping anyone (@everyone).
      await message.reply({ content: `⚠️ ${error}`, allowedMentions: { parse: [] } });
      return;
    }

    const isConfirm = args.includes('confirm');

    if (isConfirm) {
      if (!this.scrambleConfirmation) {
        await message.reply('⚠️ No pending scramble confirmation found.');
        return;
      }
      const timeoutMs = (this.options.scrambleConfirmationTimeout || 60) * 1000;
      if (Date.now() - this.scrambleConfirmation.timestamp > timeoutMs) {
        this.scrambleConfirmation = null;
        await message.reply('⚠️ Scramble confirmation expired.');
        return;
      }
      args = this.scrambleConfirmation.args;
      this.scrambleConfirmation = null;
    }

    const hasNow = args.includes('now');
    const hasDry = args.includes('dry');
    const isCancel = args.includes('cancel');
    const hasMatchEnd = args.includes('matchend');
    // Parsed after the confirm swap above, so "confirm" picks up the delay of the original command.
    const { delaySeconds } = parseScrambleArgs(args);
    const matchEndDelay = delaySeconds ?? this.options.scrambleAnnouncementDelay;

    if (isCancel) {
      this.scrambleConfirmation = null;
      const wasArmed = this._scrambleOnRoundEnd;
      await this._setScrambleArm(null);
      const cancelled = await this.cancelPendingScramble(null, null, false);
      if (cancelled || wasArmed) await message.reply('✅ Pending scramble cancelled.');
      else if (this._scrambleInProgress) await message.reply('⚠️ Cannot cancel scramble - it is already executing.');
      else await message.reply('⚠️ No pending scramble to cancel.');
    } else {
      if (this._scramblePending || this._scrambleInProgress) {
        const status = this._scrambleInProgress ? 'executing' : 'pending';
        await message.reply(`⚠️ Scramble already ${status}. Use \`!scramble cancel\` to cancel.`);
        return;
      }

      // "matchend" is exclusive: combined with "dry" it would bypass the confirmation gate
      // (which skips on hasDry) and arm a LIVE scramble; combined with "now" the intent is ambiguous.
      if (hasMatchEnd && (hasDry || hasNow)) {
        await message.reply('⚠️ Cannot combine `matchend` with `now` or `dry`. Use `!scramble matchend` on its own.');
        return;
      }

      if (this.options.requireScrambleConfirmation && !hasDry && !isConfirm) {
        this.scrambleConfirmation = { timestamp: Date.now(), args: args };
        const type = hasMatchEnd ? `end-of-round (${matchEndDelay}s after round end)` : hasNow ? 'IMMEDIATE' : 'scheduled';
        const timeoutSec = this.options.scrambleConfirmationTimeout || 60;
        await message.reply(`⚠️ Please confirm ${type} scramble by typing \`!scramble confirm\` within ${timeoutSec} seconds.`);
        return;
      }

      // Arm a deferred scramble for the end of the current round (consumed in onRoundEnded).
      if (hasMatchEnd) {
        if (this._scrambleOnRoundEnd) {
          await message.reply('⚠️ A scramble is already scheduled for the end of this round. Use `!scramble cancel` to abort.');
          return;
        }
        await this._setScrambleArm({ steamID: null, name: message.author?.username || 'Discord admin', delaySeconds });
        await message.reply(`🕒 Scramble scheduled for ${matchEndDelay}s after the END of this round. Use \`!scramble cancel\` to abort.`);
        return;
      }

      if (!hasDry) {
        const broadcastMsg = hasNow
          ? `${this.RconMessages.prefix} ${this.RconMessages.immediateManualScramble}`
          : `${this.RconMessages.prefix} ${this.formatMessage(
              this.RconMessages.manualScrambleAnnouncement,
              { delay: this.options.scrambleAnnouncementDelay }
            )}`;
        try {
          await this.server.rcon.broadcast(broadcastMsg);
        } catch (err) {
          Logger.verbose('TeamBalancer', 1, `[TeamBalancer] Error broadcasting Discord scramble message: ${err?.message || err}`);
        }
      }

      const actionDesc = hasDry ? 'dry run scramble (immediate)' : hasNow ? 'immediate scramble' : 'scramble with countdown';
      let replyMsg = `🔄 Initiating ${actionDesc}...`;
      if (!hasDry && !hasNow) {
        replyMsg += `\n⏳ Countdown: ${this.options.scrambleAnnouncementDelay}s\n📢 Broadcast sent to server.`;
      }
      if (!hasDry) {
        replyMsg += `\n⚠️ This scrambles mid-round, NOT at round end. Use \`!scramble matchend\` to wait until the round ends.`;
      }
      await message.reply(replyMsg);
      // A LIVE immediate/countdown scramble supersedes any armed end-of-round scramble.
      // Dry runs are simulations only and must not disarm a scheduled scramble.
      if (!hasDry) await this._setScrambleArm(null);
      const success = await this.initiateScramble(hasDry, hasDry || hasNow, null, null);
      if (!success) await message.reply('❌ Failed to initiate scramble.');
    }
  }

  async discordCommandToggle(message, state) {
    if (state === 'on') {
      if (!this.manuallyDisabled) return message.reply('✅ Win streak tracking is already enabled.');
      this.manuallyDisabled = false;
      try {
        await this.db.saveManuallyDisabledState(false);
      } catch (err) {
        Logger.verbose('TeamBalancer', 1, `[DB] Failed to persist enabled state: ${err.message}`);
      }
      await message.reply(`✅ ${this.enableConfirmationText()}`);
      await this.server.rcon.broadcast(`${this.RconMessages.prefix} ${this.RconMessages.system.trackingEnabled}`);
      this.mirrorRconToDiscord(this.RconMessages.system.trackingEnabled, 'info');
    } else {
      if (this.manuallyDisabled) return message.reply('✅ Win streak tracking is already disabled.');
      this.manuallyDisabled = true;
      try {
        await this.db.saveManuallyDisabledState(true);
      } catch (err) {
        Logger.verbose('TeamBalancer', 1, `[DB] Failed to persist disabled state: ${err.message}`);
      }
      await message.reply(`✅ Win streak tracking disabled.${this.seedScrambleOffNote()}`);
      await this.resetStreak('Manual disable via Discord');
      // The seed note stays on the admin reply above — players get the plain message.
      await this.server.rcon.broadcast(`${this.RconMessages.prefix} ${this.RconMessages.system.trackingDisabled}`);
      this.mirrorRconToDiscord(this.RconMessages.system.trackingDisabled, 'info');
    }
  }

  // ╔═══════════════════════════════════════╗
  // ║         ROUND EVENT HANDLERS          ║
  // ╚═══════════════════════════════════════╝


  /**
   * Triggered when the new map finishes loading and staging begins (NOT when staging ends).
   * Per SquadJS plugin dev reference: NEW_GAME fires ~260 seconds before "Live" combat actually starts.
   * At this moment, players' teamIDs may be null (unresolved by RCON). Wait ~30s before relying on team state.
   */
  async onNewGame(data) {
    if (!this.ready) return;
    try {
      Logger.verbose('TeamBalancer', 4, `[onNewGame] Event triggered with data: ${JSON.stringify(data)}`);
      
      this.gameModeCached = null;
      this.layerNameCached = null;
      this.cachedAbbreviations = {};

      let layerResolved = false;
      if (data && data.layer) {
         layerResolved = await this.resolveLayerInfo(data.layer, 'onNewGame');
      }
      
      if (!layerResolved) {
         this.startPollingGameInfo();
      }

      // Delay abbreviation polling by 5 minutes to allow RCON player data to stabilize for the new round.
      // If polling started immediately, it might capture stale role data from the previous round,
      // causing faction names to be "one match behind".
      clearTimeout(this._abbreviationPollStartTimeout);
      this._abbreviationPollStartTimeout = setTimeout(() => {
        if (this._isMounted) this.startPollingTeamAbbreviations();
      }, 5 * 60 * 1000); // 5 minutes

      this._scrambleInProgress = false;
      // A countdown armed in the previous round must not fire into this one: teams are freshly assigned
      // at NEW_GAME (teamIDs stay null for 30-60s), so it would scramble the wrong round. Driven off the
      // timer handle, not _scramblePending: the flag can still be false while the timer runs, e.g. the
      // catch in onRoundEnded clears it on its own.
      // Level 1, not 2: players were already told a scramble was coming and it silently is not. That
      // is the one signal an operator has to tune the announcement delays against, so it belongs in
      // the default log output — a too-long delay does not postpone the scramble, it cancels it.
      if (this._clearPendingScrambleCountdown()) {
        Logger.verbose('TeamBalancer', 1, '[TeamBalancer] Discarding pending scramble countdown (new game started before it could execute). The announcement delay outlasted the round — lower it if this repeats.');
      }
      if (this._scrambleOnRoundEnd) {
        Logger.verbose('TeamBalancer', 2, '[TeamBalancer] Discarding armed match-end scramble (new game started without consuming it).');
        // Don't drop an admin's command silently: tell them (and Discord) the arm was discarded.
        const armedBy = this._scrambleOnRoundEndBy;
        await this._setScrambleArm(null);
        await this._notifyScrambleDiscarded(armedBy, 'a new round started before it could fire');
      }
      try {
        const flippedTeam = this.winStreakTeam === 1 ? 2 : this.winStreakTeam === 2 ? 1 : null;
        const flippedConTeam = this.consecutiveWinsTeam === 1 ? 2 : this.consecutiveWinsTeam === 2 ? 1 : null;
        const dbRes = await this.db.saveState(flippedTeam, this.winStreakCount, flippedConTeam, this.consecutiveWinsCount);
        if (dbRes) {
          this.winStreakTeam = dbRes.winStreakTeam;
          this.winStreakCount = dbRes.winStreakCount;
          this.consecutiveWinsTeam = dbRes.consecutiveWinsTeam;
          this.consecutiveWinsCount = dbRes.consecutiveWinsCount;
          this.lastSyncTimestamp = dbRes.lastSyncTimestamp;
        } else {
          // DB write failed: apply the flip in memory anyway. Team IDs swap every round, so
          // skipping it would leave both streaks pointing at the wrong team for this round.
          this.winStreakTeam = flippedTeam;
          this.consecutiveWinsTeam = flippedConTeam;
        }
      } catch (err) {
        Logger.verbose('TeamBalancer', 1, `[DB] onNewGame saveState failed: ${err.message}`);
      }
    } catch (err) {
      Logger.verbose('TeamBalancer', 1, `[TeamBalancer] Error in onNewGame: ${err.message}`);
      this.winStreakTeam = null;
      this.winStreakCount = 0;
      try {
        const dbRes = await this.db.saveState(null, 0);
        this.winStreakTeam = null;
        this.winStreakCount = 0;
        this.consecutiveWinsTeam = null;
        this.consecutiveWinsCount = 0;
        if (dbRes) this.lastSyncTimestamp = dbRes.lastSyncTimestamp;
      } catch (err) {
        Logger.verbose('TeamBalancer', 1, `[DB] onNewGame fallback saveState failed: ${err.message}`);
      }
      this._scrambleInProgress = false;
      this._clearPendingScrambleCountdown();
      await this._setScrambleArm(null);
      this.cleanupScrambleTracking();
    }
  }

  /**
   * Triggered immediately when a team hits zero tickets or the victory condition is met.
   * Note: This occurs before the AAR (After Action Report) scoreboard and voting screens.
   */
  async onRoundEnded(data) {
    if (!this.ready) return;

    // Re-entrancy guard. Every branch below awaits RCON/DB calls before it claims the round, so a
    // second ROUND_ENDED for the same round (a re-emitted log line, a log-reader reconnect) used to
    // slip into those windows and arm a second scramble — or arm the seed trigger while the
    // match-end path was still parked on its broadcast. Claiming synchronously here closes all of
    // those at once, which is why the individual blocks can keep the natural announce-then-arm order.
    if (this._roundEndInFlight) {
      Logger.verbose('TeamBalancer', 2, '[TeamBalancer] Duplicate ROUND_ENDED ignored: the previous one is still being processed.');
      return;
    }

    // Note: roundReport is initialized early to capture state. It is always written by the
    // finally block, even when the method returns early (draw, tracking disabled, ignored
    // mode) — those rounds are logged with the fields that were filled in before the return.
    let roundReport = {
      ts: Date.now(),
      gameMode: this.gameModeCached || 'Unknown',
      layerName: this.layerNameCached || 'Unknown',
      playerCount: this.server.players ? this.server.players.length : 0,
      winner: data && data.winner ? `Team ${data.winner.team}` : 'Draw',
      scrambled: false,
      scrambleCondition: 'None'
    };

    let winnerID = null;
    let isDominant = false;
    let isStomp = false;

    // Claimed here, not at the guard above: only the finally below releases it, so a throw in the
    // prologue would latch it forever and drop every later ROUND_ENDED. Nothing awaits between the
    // guard and this line, so the check-and-claim is still atomic.
    this._roundEndInFlight = true;

    try {
      Logger.verbose('TeamBalancer', 4, `Round ended event received: ${JSON.stringify(data)}`);

      // One teardown for every path below. The round is over, so neither poller has anything left
      // worth sampling, and onNewGame restarts both. Hoisted out of the individual branches because
      // each of them returns: a branch that forgot the call (the manually-disabled path did) left
      // the 5s abbreviation poller running into the next round — onNewGame only clears the delayed
      // START handle, so it kept feeding the previous round's faction names to the new round's
      // broadcasts — and could orphan the game-info interval past any stopPollingGameInfo() reach,
      // since startPollingGameInfo() reassigns the handle without clearing the old one.
      this._stopPolling();

      // Stale-arm guard: if a restart carried the arm past the round it was armed for, its stamped
      // match start differs from the current round's by ~a full round length. Discard it (don't scramble
      // the wrong round) and fall through so THIS round is evaluated normally by the win-streak path below.
      // NOTE: server.matchStartTime is recomputed every server-info poll as Date.now() - PLAYTIME (integer
      // seconds), so it jitters within a round (sub-second normally, more when A2S info is stale). Compare
      // with a minutes-scale tolerance — comfortably above that jitter, well below a round length (a round
      // change is many minutes apart) — never strict equality, or the same round reads as different.
      // Acts only when both start times are known, so an unknown time falls through to the fire path.
      if (this._scrambleOnRoundEnd) {
        const armedMatchStart = this._scrambleOnRoundEndBy?.matchStartTime ?? null;
        const currentMatchStart = this.server.matchStartTime?.getTime() ?? null;
        const SAME_ROUND_TOLERANCE_MS = 5 * 60 * 1000; // 5 min: far above poll jitter/staleness, far below a round
        if (armedMatchStart !== null && currentMatchStart !== null && Math.abs(armedMatchStart - currentMatchStart) > SAME_ROUND_TOLERANCE_MS) {
          const armedBy = this._scrambleOnRoundEndBy;
          Logger.verbose('TeamBalancer', 2, `[TeamBalancer] Discarding armed match-end scramble: armed in a previous round (matchStart ${armedMatchStart}) but this round started at ${currentMatchStart} — a restart crossed a round boundary.`);
          await this._setScrambleArm(null);
          await this._notifyScrambleDiscarded(armedBy, 'a server restart carried it past the round it was armed for');
        }
      }

      // Parse the outcome once, before any early-returning path below, so the finally block logs
      // the winner and tickets for EVERY round — an armed match-end scramble and a seed
      // auto-scramble return before the win-streak evaluation but are still reported in full.
      const outcome = this._parseRoundOutcome(data, roundReport);
      if (!isNaN(outcome.winnerID)) winnerID = outcome.winnerID;

      // "!scramble matchend": an admin armed a deferred scramble for the end of this round.
      // Consumed first, before any auto/streak logic, so it fires regardless of win-streak
      // tracking, match outcome (incl. draws), or ignored/seed modes. Mirrors the automatic
      // round-end scramble path (broadcast -> countdown -> execute in the post-round window).
      if (this._scrambleOnRoundEnd) {
        const armedBy = this._scrambleOnRoundEndBy;
        await this._setScrambleArm(null);

        // The early return below skips the main path, but the finally block still logs this
        // round — give the report a layer even when this round's own never resolved.
        this._applyLayerFallback(roundReport);

        if (!this._scramblePending && !this._scrambleInProgress) {
          // Only attribute the scramble to this path when it actually initiates one.
          roundReport.scrambled = true;
          roundReport.scrambleCondition = 'Manual Match End';
          // Bound once so the announcement and the countdown can never disagree.
          const delay = armedBy?.delaySeconds ?? this.options.scrambleAnnouncementDelay;
          const msg = `${this.RconMessages.prefix} ${this.formatMessage(this.RconMessages.matchEndScrambleAnnouncement, { delay })}`;
          try {
            await this.server.rcon.broadcast(msg);
          } catch (err) {
            Logger.verbose('TeamBalancer', 1, `Failed to broadcast match-end scramble announcement: ${err.message}`);
          }
          this.mirrorRconToDiscord(msg, 'warning');
          this.initiateScramble(false, false, null, null, delay).catch(err =>
            Logger.verbose('TeamBalancer', 1, `[initiateScramble] Unhandled error: ${err.message}`)
          );
        } else {
          // Another scramble is already pending/executing — don't double up, but don't stay silent either.
          Logger.verbose('TeamBalancer', 2, '[TeamBalancer] Armed match-end scramble skipped: another scramble is already pending or in progress.');
          if (armedBy?.steamID) {
            try {
              await this.server.rcon.warn(armedBy.steamID, `${this.RconMessages.prefix} Your scheduled end-of-round scramble was skipped — another scramble is already pending or executing.`);
            } catch (err) {
              Logger.verbose('TeamBalancer', 1, `Failed to warn admin about skipped match-end scramble: ${err.message}`);
            }
          }
        }
        return;
      }

      // Seed auto-scramble: fires when a Seed round ends, independent of enableWinStreakTracking
      // and of the round outcome (an admin switching the layer mid-seed ends the round without a
      // winner). Consumed after the armed match-end scramble so an admin's explicit command wins,
      // and returns either way so the round is not ALSO reported as a draw or an ignored win
      // further down.
      // Gated on manuallyDisabled: "!teambalancer off" is the admin kill switch, and a scramble
      // firing at the end of the next Seed round after someone turned the plugin off is exactly
      // the surprise that switch exists to prevent. Note the asymmetry with the config flag above
      // it — enableWinStreakTracking is about STREAKS and never governed seeding.
      // Still gated on isIgnoredMatch(): the trigger belongs to Seed rounds that are excluded from
      // streak tracking. An operator who takes "Seed" out of ignoredGameModes wants those rounds
      // evaluated like any other, not auto-scrambled.
      // The layer fallback has deliberately NOT run yet — a round whose own layer never resolved
      // must not be shuffled on the strength of the previous round's layer.
      if (this.isIgnoredMatch() && this.isSeedMatch() && this.options.enableSeedAutoScramble && !this.manuallyDisabled) {
        // Don't announce or claim attribution for a scramble initiateScramble would refuse — but a
        // Seed round still never feeds the streak, so clear it on the way out.
        if (this._scramblePending || this._scrambleInProgress) {
          Logger.verbose('TeamBalancer', 2, '[TeamBalancer] Seed auto-scramble skipped: another scramble is already pending or in progress.');
          await this.resetStreak('Seed round ended (scramble already pending)');
          return;
        }
        roundReport.scrambled = true;
        roundReport.scrambleCondition = 'Seed Auto Scramble';
        Logger.verbose('TeamBalancer', 2, `[TeamBalancer] Seed match ended with ${this.server.players.length} players. Triggering auto-scramble.`);
        // Bound once and used for the announcement AND the countdown — the text must never quote a
        // delay the timer does not actually run on.
        const seedDelay = this.options.seedScrambleAnnouncementDelay;
        const msg = `${this.RconMessages.prefix} ${this.formatMessage(this.RconMessages.seedScrambleAnnouncement, { delay: seedDelay })}`;
        try {
          await this.server.rcon.broadcast(msg);
        } catch (err) {
          Logger.verbose('TeamBalancer', 1, `Failed to broadcast seed scramble announcement: ${err.message}`);
        }
        this.mirrorRconToDiscord(msg, 'warning');
        this.initiateScramble(false, false, null, null, seedDelay).catch(err =>
          Logger.verbose('TeamBalancer', 1, `[initiateScramble] Unhandled error: ${err.message}`)
        );
        // Seed rounds never feed the streak, so clear it here rather than leaving it to
        // executeScramble — that reset is skipped when the scrambler returns an empty plan.
        await this.resetStreak('Seed round ended');
        return;
      }

      if (!this.options.enableWinStreakTracking || this.manuallyDisabled) {
        Logger.verbose('TeamBalancer', 4, 'Win streak tracking disabled, skipping round evaluation.');
        return;
      }

      // Only now: everything below reads the layer for thresholds, ignored-mode matching and the
      // report, all of which tolerate the previous round's layer as a guess.
      this._applyLayerFallback(roundReport);

      // No layer has resolved since startup, so there was nothing to fall back on. The seed and
      // ignored-mode checks both answer "no" on an empty layer, so a Seed round would be counted
      // as a competitive one. Leave the streak untouched: this may be a Seed round that must not
      // count, or a real one whose layer never arrived, and discarding a real streak is worse.
      // 'Unknown' is the placeholder resolveLayerInfo() stores for a layer object without fields.
      const unresolved = (value) => value == null || value === 'Unknown';
      if (unresolved(this.gameModeCached) && unresolved(this.layerNameCached)) {
        Logger.verbose('TeamBalancer', 1, '[TeamBalancer] Skipping round evaluation: no layer resolved since startup, so this round cannot be classified. Streak left unchanged.');
        return;
      }

      // Check for Draw (Winner is null)
      if (!data || !data.winner) {
        Logger.verbose('TeamBalancer', 2, 'Round ended in a Draw.');
        const msg = `${this.RconMessages.prefix} ${this.RconMessages.draw}`;
        try {
          await this.server.rcon.broadcast(msg);
        } catch (err) {
          Logger.verbose('TeamBalancer', 1, `Failed to broadcast draw message: ${err.message}`);
        }
        this.mirrorRconToDiscord(msg, 'info');
        return await this.resetStreak('Draw');
      }

      // Already parsed into the report above; the win-streak evaluation needs it complete.
      const { winnerTickets, loserTickets, margin, winnerName, loserName } = outcome;
      if (isNaN(outcome.winnerID) || isNaN(winnerTickets) || isNaN(loserTickets)) {
        Logger.verbose('TeamBalancer', 1, 'Could not parse round end data, skipping evaluation.');
        return;
      }

      Logger.verbose('TeamBalancer', 4, `Parsed winnerID=${winnerID}, winnerTickets=${winnerTickets}, loserTickets=${loserTickets}, margin=${margin}`);

      if (this.isIgnoredMatch()) {
        Logger.verbose('TeamBalancer', 2, `[TeamBalancer] Ignored match ended (${this.gameModeCached} / ${this.layerNameCached}). Resetting streak metrics.`);
        
        // Reached only when no seed auto-scramble fired — that path returned above.
        let broadcastWinnerName = winnerName;
        let broadcastLoserName = loserName;
        if (!this.options.useGenericTeamNamesInBroadcasts) {
          if (!/^The\s+/i.test(winnerName) && !winnerName.startsWith('Team ')) broadcastWinnerName = 'The ' + winnerName;
          if (!/^The\s+/i.test(loserName) && !loserName.startsWith('Team ')) broadcastLoserName = 'The ' + loserName;
        }
        const msg = `${this.RconMessages.prefix} ${broadcastWinnerName} defeated ${broadcastLoserName} | (${margin} tickets)`;
        try {
          await this.server.rcon.broadcast(msg);
        } catch (err) {
          Logger.verbose('TeamBalancer', 1, `Failed to broadcast standard seed win message: ${err.message}`);
        }
        this.mirrorRconToDiscord(msg, 'info');

        await this.resetStreak('Ignored match ended');
        return;
      }

      // --- Consecutive Wins Tracking (Independent of Dominance) ---
      // All non-ignored modes track consecutive wins.
      // Seed/Jensen are already handled by the early return above.
      if (this.consecutiveWinsTeam === winnerID) {
        this.consecutiveWinsCount++;
      } else {
        this.consecutiveWinsTeam = winnerID;
        this.consecutiveWinsCount = 1;
      }
      Logger.verbose('TeamBalancer', 4, `Consecutive wins: Team ${this.consecutiveWinsTeam} has ${this.consecutiveWinsCount} wins.`);

      if (this._scramblePending || this._scrambleInProgress) return;

      if (this.options.maxConsecutiveWinsWithoutThreshold > 0 && this.consecutiveWinsCount >= this.options.maxConsecutiveWinsWithoutThreshold) {
        roundReport.scrambled = true;
        roundReport.scrambleCondition = 'Consecutive Wins';
        Logger.verbose('TeamBalancer', 2, `[ConsecutiveWins] Triggered! Count: ${this.consecutiveWinsCount} >= Threshold: ${this.options.maxConsecutiveWinsWithoutThreshold}`);
        const message = `${this.RconMessages.prefix} ${this.formatMessage(this.RconMessages.consecutiveWinsScramble, {
          team: this.getTeamName(winnerID),
          count: this.consecutiveWinsCount,
          delay: this.options.scrambleAnnouncementDelay
        })}`;
        
        try {
          await this.server.rcon.broadcast(message);
        } catch (e) {
          Logger.verbose('TeamBalancer', 1, `Failed to broadcast consecutive wins scramble message: ${e.message}`);
        }
        this.mirrorRconToDiscord(message, 'warning');
        this.initiateScramble(false, false).catch(err =>
          Logger.verbose('TeamBalancer', 1, `[initiateScramble] Unhandled error: ${err.message}`)
        );
        return;
      }

      const gameModeLower = this.gameModeCached?.toLowerCase() || '';
      const isInvasion = gameModeLower.includes('invasion');
      // Territory Control is symmetric like RAAS/AAS and differs only in its numbers, and only once
      // an operator sets them. SquadJS spells the mode "Territory Control" or "TC" depending on the source.
      const isTC = gameModeLower === 'tc' || gameModeLower.includes('territory control');
      const singleRoundThreshold =
        (isTC ? this.options.tcSingleRoundScrambleThreshold : null) ?? this.options.singleRoundScrambleThreshold;

      if (this.options.enableSingleRoundScramble && !isInvasion && margin >= singleRoundThreshold) {
        roundReport.scrambled = true;
        roundReport.scrambleCondition = 'Single Round Margin';
        Logger.verbose('TeamBalancer', 2, `[SingleRoundScramble] Triggered! Margin: ${margin} >= Threshold: ${singleRoundThreshold}`);
        const message = `${this.RconMessages.prefix} ${this.formatMessage(this.RconMessages.singleRoundScramble, {
          margin,
          delay: this.options.scrambleAnnouncementDelay
        })}`;
        try {
          await this.server.rcon.broadcast(message);
        } catch (broadcastErr) {
          Logger.verbose('TeamBalancer', 1, `Failed to broadcast single-round scramble message: ${broadcastErr.message}`);
        }
        this.mirrorRconToDiscord(message, 'warning');
        this.initiateScramble(false, false).catch(err =>
          Logger.verbose('TeamBalancer', 1, `[initiateScramble] Unhandled error: ${err.message}`)
        );
        return;
      }

      const dominantThreshold =
        (isTC ? this.options.tcDominantThreshold : null) ?? this.options.minTicketsToCountAsDominantWin ?? 175;
      const stompThreshold = Math.floor(dominantThreshold * 1.5);
      const closeGameMargin = Math.floor(dominantThreshold * 0.34);
      const moderateWinThreshold = Math.floor((dominantThreshold + closeGameMargin) / 2);

      Logger.verbose('TeamBalancer', 4, `Thresholds computed: {
        gameMode: ${this.gameModeCached},
        isInvasion: ${isInvasion},
        dominantThreshold: ${dominantThreshold},
        stompThreshold: ${stompThreshold},
        closeGameMargin: ${closeGameMargin},
        moderateWinThreshold: ${moderateWinThreshold}
      }`);

      const invasionAttackThreshold = this.options.invasionAttackTeamThreshold ?? 300;
      const invasionDefenceThreshold = this.options.invasionDefenceTeamThreshold ?? 500;

      if (isInvasion) {
        if (
          (winnerID === 1 && margin >= invasionAttackThreshold) ||
          (winnerID === 2 && margin >= invasionDefenceThreshold)
        ) {
          isDominant = true;
          isStomp = true; // Treat invasion dominant as stomp for messaging
        }
      } else {
        isDominant = margin >= dominantThreshold;
        isStomp = margin >= stompThreshold;
      }
      Logger.verbose('TeamBalancer', 4, `Dominance state: isDominant=${isDominant}, isStomp=${isStomp}`);

      Logger.verbose('TeamBalancer', 4, `Team names for broadcast: winnerName=${winnerName}, loserName=${loserName}`);

      let broadcastWinnerName = winnerName;
      let broadcastLoserName = loserName;
      if (!this.options.useGenericTeamNamesInBroadcasts) {
        if (!/^The\s+/i.test(winnerName) && !winnerName.startsWith('Team ')) {
          broadcastWinnerName = 'The ' + winnerName;
        }
        if (!/^The\s+/i.test(loserName) && !loserName.startsWith('Team ')) {
          broadcastLoserName = 'The ' + loserName;
        }
      }

      const teamNames = { winnerName: broadcastWinnerName, loserName: broadcastLoserName };
      Logger.verbose('TeamBalancer', 4, `Final team names for broadcast: winnerName=${teamNames.winnerName}, loserName=${teamNames.loserName}`);

      if (!isDominant) {
        Logger.verbose('TeamBalancer', 4, 'Handling non-dominant win branch.');
        if (this.options.showWinStreakMessages) {
          let template;

          if (this.winStreakTeam && this.winStreakTeam !== winnerID) {
            template = this.RconMessages.nonDominant.streakBroken;
          } else if (isInvasion) {
            template =
              winnerID === 1
                ? this.RconMessages.nonDominant.invasionAttackWin
                : this.RconMessages.nonDominant.invasionDefendWin;
          } else {
            // Off dominantThreshold, not the raw option: the ladder describes how far short of
            // dominance the win fell, so it has to use the scale the dominance test just used.
            const veryCloseCutoff = Math.floor(dominantThreshold * 0.11);
            const closeCutoff = Math.floor(dominantThreshold * 0.45);
            const tacticalCutoff = Math.floor(dominantThreshold * 0.68);

            if (margin < veryCloseCutoff) {
              template = this.RconMessages.nonDominant.narrowVictory;
            } else if (margin < closeCutoff) {
              template = this.RconMessages.nonDominant.marginalVictory;
            } else if (margin < tacticalCutoff) {
              template = this.RconMessages.nonDominant.tacticalAdvantage;
            } else {
              template = this.RconMessages.nonDominant.operationalSuperiority;
            }
          }
            Logger.verbose('TeamBalancer', 4, `Using template for non-dominant win: ${template}`);

          const message = `${this.RconMessages.prefix} ${this.formatMessage(template, {
            team: teamNames.winnerName,
            loser: teamNames.loserName,
            margin
          })}`;
          Logger.verbose('TeamBalancer', 4, `Broadcasting non-dominant message: ${message}`);
          try {
            await this.server.rcon.broadcast(message);
          } catch (broadcastErr) {
            Logger.verbose('TeamBalancer', 1, `Failed to broadcast non-dominant message: ${broadcastErr.message}`);
          }
          this.mirrorRconToDiscord(message, 'info');
        }
        return await this.resetStreak(`Non-dominant win by team ${winnerID}`, false);
      }

      Logger.verbose('TeamBalancer', 4, 'Dominant win detected under standard mode.');
      Logger.verbose('TeamBalancer', 4, `Current streak: winStreakTeam=${this.winStreakTeam}, winStreakCount=${this.winStreakCount}`);

      const streakBroken = this.winStreakTeam && this.winStreakTeam !== winnerID;
      if (streakBroken) {
        Logger.verbose('TeamBalancer', 4, `Streak broken. Previous streak team: ${this.winStreakTeam}`);
        await this.resetStreak('Streak broken by opposing team', false);
      }

      try {
        const dbRes = await this.db.incrementStreak(winnerID, this.consecutiveWinsTeam, this.consecutiveWinsCount);
        if (dbRes) {
          this.winStreakTeam = dbRes.winStreakTeam;
          this.winStreakCount = dbRes.winStreakCount;
          this.consecutiveWinsTeam = dbRes.consecutiveWinsTeam;
          this.consecutiveWinsCount = dbRes.consecutiveWinsCount;
          this.lastSyncTimestamp = dbRes.lastSyncTimestamp;
        } else {
          // Fallback if DB fails
          this.winStreakTeam = winnerID;
          this.winStreakCount++;
        }
        Logger.verbose('TeamBalancer', 4, `New win streak started: team ${this.winStreakTeam}, count ${this.winStreakCount}`);
      } catch (err) {
        Logger.verbose('TeamBalancer', 1, `[DB] incrementStreak failed: ${err.message}`);
      }

      const targetReportChannel = this.discordReportChannel || this.discordChannel;
      if (targetReportChannel && isDominant) {
        DiscordHelpers.sendDiscordMessage(targetReportChannel, {
          embeds: [DiscordHelpers.buildWinStreakEmbed(
            teamNames.winnerName,
            winnerID,
            this.winStreakCount,
            this.options.maxWinStreak,
            margin,
            true
          )]
        });
      }

      const scrambleComing = this.winStreakCount >= this.options.maxWinStreak;
      Logger.verbose('TeamBalancer', 4, `Scramble check: winStreakCount=${this.winStreakCount}, maxWinStreak=${this.options.maxWinStreak}, scrambleComing=${scrambleComing}`);

      if (this.options.showWinStreakMessages && !scrambleComing) {
        let template;

        if (isInvasion) {
          template =
            winnerID === 1
              ? this.RconMessages.dominant.invasionAttackStomp
              : this.RconMessages.dominant.invasionDefendStomp;
        } else if (isStomp) {
          template = this.RconMessages.dominant.stomped;
        } else {
          template = this.RconMessages.dominant.steamrolled;
        }
        Logger.verbose('TeamBalancer', 4, `Using template for dominant win: ${template}`);

        const message = `${this.RconMessages.prefix} ${this.formatMessage(template, {
          team: teamNames.winnerName,
          loser: teamNames.loserName,
          margin
        })}`;
        Logger.verbose('TeamBalancer', 4, `Broadcasting dominant win message: ${message}`);
        try {
          await this.server.rcon.broadcast(message);
        } catch (broadcastErr) {
          Logger.verbose('TeamBalancer', 1, `Failed to broadcast dominant win message: ${broadcastErr.message}`);
        }
        this.mirrorRconToDiscord(message, 'info');
      }

      Logger.verbose('TeamBalancer', 4, `Evaluating scramble trigger: streakCount=${this.winStreakCount}, streakTeam=${this.winStreakTeam}, margin=${margin}`);
      Logger.verbose('TeamBalancer', 4, `_scramblePending=${this._scramblePending}, _scrambleInProgress=${this._scrambleInProgress}`);

      if (this._scramblePending || this._scrambleInProgress) return;

      if (this.winStreakCount >= this.options.maxWinStreak) {
        roundReport.scrambled = true;
        roundReport.scrambleCondition = 'Win Streak Threshold';
        Logger.verbose('TeamBalancer', 4, `Scramble condition met. Preparing to broadcast announcement.`);
        const message = this.formatMessage(this.RconMessages.scrambleAnnouncement, {
          team: teamNames.winnerName,
          count: this.winStreakCount,
          margin,
          delay: this.options.scrambleAnnouncementDelay
        });
        Logger.verbose('TeamBalancer', 4, `Scramble announcement message: ${message}`);
        try {
          await this.server.rcon.broadcast(`${this.RconMessages.prefix} ${message}`);
        } catch (broadcastErr) {
          Logger.verbose('TeamBalancer', 1, `Failed to broadcast scramble announcement: ${broadcastErr.message}`);
        }
        this.mirrorRconToDiscord(`${this.RconMessages.prefix} ${message}`, 'warning');
        const targetReportChannel = this.discordReportChannel || this.discordChannel;
        if (targetReportChannel) {
          DiscordHelpers.sendDiscordMessage(targetReportChannel, { embeds: [DiscordHelpers.buildScrambleTriggeredEmbed('Win streak threshold reached', teamNames.winnerName, this.winStreakCount, this.options.scrambleAnnouncementDelay)] });
        }
        this.initiateScramble(false, false).catch(err =>
          Logger.verbose('TeamBalancer', 1, `[initiateScramble] Unhandled error: ${err.message}`)
        );
      }
    } catch (err) {
      Logger.verbose('TeamBalancer', 1, `[TeamBalancer] Error in onRoundEnded: ${err.message}`);      
      
      const targetReportChannel = this.discordReportChannel || this.discordChannel;
      if (targetReportChannel) {
        const embed = DiscordHelpers.buildFatalErrorEmbed(err, 'Round End Processing', this);
        DiscordHelpers.sendDiscordMessage(targetReportChannel, { embeds: [embed] });
      }

      this.winStreakTeam = null;
      this.winStreakCount = 0;
      this._scrambleInProgress = false;
      // Clear the countdown handle with the flag: a path that already armed one (streak,
      // consecutive wins) then threw would otherwise leave the timer running while
      // cancelPendingScramble() reads _scramblePending === false and refuses to abort it.
      this._clearPendingScrambleCountdown();
      this.cleanupScrambleTracking();
     } finally {
       this._roundEndInFlight = false;
       roundReport.isDominantWin = isDominant ?? null;
       roundReport.winStreak = this.winStreakCount;
       roundReport.consecutiveWins = this.consecutiveWinsCount;

      let eloLogString = '';
      try {
        const eloTrackerPlugin = this.server.plugins?.find(p => p.constructor.name === 'EloTracker');
        if (eloTrackerPlugin) {
          let eloMap = eloTrackerPlugin.lastRoundSnapshot;
          if (!eloMap || eloMap.size === 0) {
            if (eloTrackerPlugin.eloCache && eloTrackerPlugin.eloCache.size > 0) {
              eloMap = eloTrackerPlugin.eloCache;
            } else if (typeof eloTrackerPlugin.getRatingsByEosIDs === 'function') {
              const eosIDs = this.server.players.map(p => p.eosID);
              eloMap = await eloTrackerPlugin.getRatingsByEosIDs(eosIDs);
            }
          }

          if (eloMap) {
            let t1Mu = 0, t2Mu = 0, t1Regs = 0, t2Regs = 0;
            let t1Count = 0, t2Count = 0;
            const threshold = eloTrackerPlugin.thresholds?.regularMinGames || 10;
            const defaultMu = eloTrackerPlugin.options?.defaultMu || 25.0;

            for (const p of this.server.players) {
              const rating = eloMap.get(p.eosID);
              const mu = rating ? rating.mu : defaultMu;
              const roundsPlayed = rating ? (rating.roundsPlayed || 0) : 0;
              const isReg = roundsPlayed >= threshold;

              if (String(p.teamID) === '1') {
                t1Mu += mu;
                t1Count++;
                if (isReg) t1Regs++;
              } else if (String(p.teamID) === '2') {
                t2Mu += mu;
                t2Count++;
                if (isReg) t2Regs++;
              }
            }

            roundReport.team1AvgMu = t1Count > 0 ? (t1Mu / t1Count) : defaultMu;
            roundReport.team2AvgMu = t2Count > 0 ? (t2Mu / t2Count) : defaultMu;
            roundReport.team1Regs = t1Regs;
            roundReport.team2Regs = t2Regs;
            roundReport.muDelta = Math.abs(roundReport.team1AvgMu - roundReport.team2AvgMu);
            roundReport.regDelta = Math.abs(t1Regs - t2Regs);
            
            eloLogString = ` | ELO Δ: ${roundReport.muDelta.toFixed(2)}μ | Reg Δ: ${roundReport.regDelta}`;
          }
        }
      } catch (err) {
        Logger.verbose('TeamBalancer', 1, `[TeamBalancer] Failed to append ELO data to round report: ${err.message}`);
      }

      // Log to console
      Logger.verbose('TeamBalancer', 1, `[Round Report] Match: ${roundReport.layerName} | Mode: ${roundReport.gameMode} | Players: ${roundReport.playerCount} | Winner: ${roundReport.winnerName || roundReport.winner} | Tickets: ${roundReport.winnerTickets} to ${roundReport.loserTickets} (Margin: ${roundReport.ticketMargin}) | Scrambled: ${roundReport.scrambled} | Condition: ${roundReport.scrambleCondition} | Win Streak: ${roundReport.winStreak}${eloLogString}`);

      // Log to JSONL
      try {
        const logPath = path.resolve(process.cwd(), this.options.reportLogPath || 'team-balancer-reports.jsonl');
        await fs.promises.appendFile(logPath, JSON.stringify(roundReport) + '\n');
      } catch (logErr) {
        Logger.verbose('TeamBalancer', 1, `[TeamBalancer] Failed to write round report to JSONL: ${logErr.message}`);
      }

      // Log to database
      if (this.options.enableDatabaseLogging) {
        // Compute matchId and roundStartTime from server.matchStartTime
        const roundStartTime = this.server.matchStartTime?.getTime() ?? null;
        let matchId = null;
        if (roundStartTime !== null) {
          matchId = Math.floor(roundStartTime / 1000).toString(36).slice(-8);
        } else {
          Logger.verbose('TeamBalancer', 2, '[DB] Warning: server.matchStartTime is null — matchId will be null. Cross-plugin joins will not be possible for this round.');
        }

        this.db.insertRoundReport({
          ts: roundReport.ts,
          matchId: matchId,
          roundStartTime: roundStartTime,
          layerName: roundReport.layerName,
          gameMode: roundReport.gameMode,
          playerCount: roundReport.playerCount,
          winningTeamID: winnerID ?? null,
          winnerName: roundReport.winnerName ?? null,
          loserName: roundReport.loserName ?? null,
          winnerTickets: roundReport.winnerTickets ?? null,
          loserTickets: roundReport.loserTickets ?? null,
          ticketMargin: roundReport.ticketMargin ?? null,
          isDominantWin: roundReport.isDominantWin ?? null,
          winStreakTeam: this.winStreakTeam,
          winStreakCount: this.winStreakCount,
          consecutiveWinsTeam: this.consecutiveWinsTeam,
          consecutiveWinsCount: this.consecutiveWinsCount,
          scrambled: roundReport.scrambled ?? false,
          scrambleCondition: roundReport.scrambleCondition ?? null,
          scrambleType: roundReport.scrambleType ?? null
        }).catch(err =>
          Logger.verbose('TeamBalancer', 1, `[DB] Round report insert failed: ${err.message}`)
        );
      }
    }
  }

  async resetStreak(reason = 'unspecified', resetConsecutive = true) {
    Logger.verbose('TeamBalancer', 4, `Resetting streak: ${reason}`);
    try {
      const dbRes = await this.db.saveState(
        null, 
        0, 
        resetConsecutive ? null : this.consecutiveWinsTeam, 
        resetConsecutive ? 0 : this.consecutiveWinsCount
      );
      this.winStreakTeam = null;
      this.winStreakCount = 0;
      if (resetConsecutive) {
        this.consecutiveWinsTeam = null;
        this.consecutiveWinsCount = 0;
      }
      if (dbRes) this.lastSyncTimestamp = dbRes.lastSyncTimestamp;
    } catch (err) {
      Logger.verbose('TeamBalancer', 1, `[DB] resetStreak saveState failed: ${err.message}`);
    }
    // Deliberately does NOT touch _scramblePending: resetting counters says nothing about an
    // armed countdown. Clearing it here made every caller (a draw, an ignored round, the
    // !teambalancer off toggle) silently orphan a running countdown — cancelPendingScramble
    // could no longer see it while the timer still fired. executeScramble clears it instead.
  }

  // ╔═══════════════════════════════════════╗
  // ║        SCRAMBLE EXECUTION FLOW        ║
  // ╚═══════════════════════════════════════╝

  async initiateScramble(isSimulated = false, immediate = false, steamID = null, player = null, delaySeconds = null) {
    if (this._scramblePending || this._scrambleInProgress) {
      Logger.verbose('TeamBalancer', 4, 'Scramble initiation blocked: scramble already pending or in progress.');
      return false;
    }
    const adminName = player?.name || (steamID ? `admin ${steamID}` : 'system');
    
    if (isSimulated) {
      Logger.verbose('TeamBalancer', 2, `[TeamBalancer] Simulating immediate scramble initiated by ${adminName}`);
      await this.executeScramble(true, steamID, player);
      return true;
    }
    
    if (!immediate) {      
      this._scramblePending = true;
      // Callers with a timing window of their own pass it in — the seed auto-scramble does, because
      // the gap between a Seed round ending and the map change is far shorter than the global delay
      // (and a countdown still armed at NEW_GAME is discarded, i.e. the scramble never happens).
      // ?? not ||, so a deliberately small delay is not thrown away as falsy.
      const delay = delaySeconds ?? this.options.scrambleAnnouncementDelay;
      this._scrambleCountdownTimeout = setTimeout(async () => {
        // Drop the handle first: a non-null handle must mean "a countdown is still armed", which is
        // what NEW_GAME/unmount/cancel check before tearing it down.
        this._scrambleCountdownTimeout = null;
        Logger.verbose('TeamBalancer', 4, 'Scramble countdown finished, executing scramble.');
        await this.executeScramble(false, steamID, player);
      }, delay * 1000);
      return true;
    } else {      
      Logger.verbose('TeamBalancer', 2, `[TeamBalancer] Immediate live scramble initiated by ${adminName}`);
      await this.executeScramble(false, steamID, player);
      return true;
    }
  }

  transformSquadJSData(squads, players) {
    Logger.verbose('TeamBalancer', 4, 'Transforming SquadJS data for scrambler...');
    
    const normalizedSquads = (squads || []).filter(
      (squad) =>
        squad &&
        squad.squadID &&
        squad.teamID &&
        typeof squad.squadID !== 'undefined' &&
        typeof squad.teamID !== 'undefined'
    );

    // NOTE: Per SquadJS Plugin Dev Reference §3 (Null-TeamID Lifecycle):
    // At NEW_GAME, players' teamIDs can be null (unresolved by RCON) for 30-60 seconds.
    // On full servers (93+ players), this can affect up to 94+ players simultaneously.
    // We filter them out here (they cannot be moved without a valid teamID anyway).
    // If significant numbers are dropped, log a warning — this usually indicates
    // a manual scramble triggered shortly after NEW_GAME before RCON state resolved.
    const allValidPlayers = (players || []).filter(
      (player) =>
        player &&
        player.eosID &&
        typeof player.eosID === 'string' &&
        typeof player.teamID !== 'undefined'
    );

    const normalizedPlayers = allValidPlayers.filter((player) => player.teamID !== null);
    const droppedNullTeamPlayers = allValidPlayers.filter((player) => player.teamID === null);

    if (droppedNullTeamPlayers.length > 0) {
      Logger.verbose('TeamBalancer', 1, 
        `⚠️ [Scramble] Dropped ${droppedNullTeamPlayers.length} players with null teamID during transformSquadJSData. ` +
        `This is normal at NEW_GAME (players loading into round). ` +
        `Consider delaying manual scrambles ~30-60s after map load to allow RCON team resolution.`
      );
    }

    Logger.verbose('TeamBalancer', 4, `Input validation: ${normalizedSquads.length} valid squads, ${normalizedPlayers.length} valid players${droppedNullTeamPlayers.length > 0 ? ` (dropped ${droppedNullTeamPlayers.length} null-teamID)` : ''}`);
    
    const squadPlayerMap = new Map();

    for (const player of normalizedPlayers) {
      if (player.squadID) {
        const squadKey = `T${player.teamID}-S${player.squadID}`;
        if (!squadPlayerMap.has(squadKey)) {
          squadPlayerMap.set(squadKey, []);
        }
        squadPlayerMap.get(squadKey).push(player.eosID);
      }
    }

    Logger.verbose('TeamBalancer', 4, `Squad-player mapping created for ${squadPlayerMap.size} squads`);
    
    const transformedSquads = normalizedSquads.map((squad) => {
      const squadKey = `T${squad.teamID}-S${squad.squadID}`;
      const playersInSquad = squadPlayerMap.get(squadKey) || [];

      const transformed = {
        id: squadKey, // Now unique (e.g., T1-S5)
        teamID: String(squad.teamID), // Ensure string format
        players: playersInSquad,
        locked: squad.locked === 'True' || squad.locked === true // Handle both string and boolean
      };

      Logger.verbose('TeamBalancer', 4, `Transformed squad ${squadKey}: ${playersInSquad.length} players, team ${transformed.teamID}, locked: ${transformed.locked}`);

      return transformed;
    });
    
    const transformedPlayers = normalizedPlayers.map((player) => ({
      eosID: player.eosID,
      teamID: String(player.teamID), // Ensure string format
      squadID: player.squadID ? `T${player.teamID}-S${player.squadID}` : null
    }));

    Logger.verbose('TeamBalancer', 4, `Transformation complete: ${transformedSquads.length} squads, ${transformedPlayers.length} players`);
    
    if (transformedSquads.length > 0) {
      Logger.verbose('TeamBalancer', 4, `Sample transformed squad:`, JSON.stringify(transformedSquads[0], null, 2));
    }
    if (transformedPlayers.length > 0) {
      Logger.verbose('TeamBalancer', 4, `Sample transformed player:`, JSON.stringify(transformedPlayers[0], null, 2));
    }

    return {
      squads: transformedSquads,
      players: transformedPlayers
    };
  }

  async executeScramble(isSimulated = false, steamID = null, player = null) {
    if (this._scrambleInProgress) {
      Logger.verbose('TeamBalancer', 1, 'Scramble already in progress.');
      return false;
    }

    this._scrambleInProgress = true;    
    const adminName = player?.name || (steamID ? `admin ${steamID}` : 'system');
    Logger.verbose('TeamBalancer', 4, `Scramble started by ${adminName}`);

    // For the JSON scramble report written in the finally block.
    let swapPlan = null;
    let preScrambleState = null;
    let executionReport = null;
    try {
      let broadcastMessage;
      if (isSimulated) {
        broadcastMessage = `${this.RconMessages.prefix} ${this.RconMessages.executeDryRunMessage.trim()}`;
        Logger.verbose('TeamBalancer', 2, `[TeamBalancer] Simulating scramble initiated by ${adminName}`);
      } else {
        broadcastMessage = `${this.RconMessages.prefix} ${this.RconMessages.executeScrambleMessage.trim()}`;
        Logger.verbose('TeamBalancer', 2, `[TeamBalancer] Executing scramble initiated by ${adminName}`);
      }

      Logger.verbose('TeamBalancer', 4, `Broadcasting: "${broadcastMessage}"`);      
      if (!isSimulated) {
        try {
          await this.server.rcon.broadcast(broadcastMessage);
        } catch (broadcastErr) {          
          Logger.verbose('TeamBalancer', 1, `Failed to broadcast scramble execution message: ${broadcastErr.message}`);
        }
        this.mirrorRconToDiscord(broadcastMessage, 'scramble');
      }

      const { squads: transformedSquads, players: transformedPlayers } = this.transformSquadJSData(
        this.server.squads,
        this.server.players
      );

      // Roster before the scramble, for the JSON scramble report (only built when reports are on).
      if (this.options.scrambleReportPath) {
        const playerByEos = new Map(this.server.players.map((p) => [p.eosID, p]));
        const playerInfo = (eosID) => ({
          eosID,
          name: playerByEos.get(eosID)?.name ?? 'Unknown',
          steamID: playerByEos.get(eosID)?.steamID ?? null
        });
        const squadsOf = (teamID) => transformedSquads
          .filter((s) => s.teamID === teamID)
          .map((s) => ({ squadID: s.id, locked: s.locked, players: s.players.map(playerInfo) }));
        const unassignedOf = (teamID) => transformedPlayers
          .filter((p) => p.teamID === teamID && !p.squadID)
          .map((p) => playerInfo(p.eosID));
        preScrambleState = {
          winStreakTeam: this.winStreakTeam,
          winStreakCount: this.winStreakCount,
          t1Squads: squadsOf('1'),
          t2Squads: squadsOf('2'),
          t1Unassigned: unassignedOf('1'),
          t2Unassigned: unassignedOf('2')
        };
      }

      let eloMap = null;
      let minPlayersToMove = 0;
      let maxPlayersToMove = 0;

      if (this.options.useEloForBalance) {
        const eloTrackerPlugin = this.server.plugins?.find(p => p.constructor.name === 'EloTracker');
        if (eloTrackerPlugin) {
          try {
            const snapshot = eloTrackerPlugin.lastRoundSnapshot;
            if (snapshot && snapshot.size > 0) {
              eloMap = snapshot;
              Logger.verbose('TeamBalancer', 2, `[TeamBalancer] Using ELO round snapshot (${eloMap.size} players).`);
            } else {
              const eosIDs = transformedPlayers.map(p => p.eosID);
              eloMap = await eloTrackerPlugin.getRatingsByEosIDs(eosIDs);
              Logger.verbose('TeamBalancer', 2, `[TeamBalancer] ELO snapshot empty, fell back to DB read (${eloMap.size} players).`);
            }

            // --- Enforce 40-55 Person Scramble for Edge Cases ---
            // If teams are already extremely close in ELO (diff < 0.4), the scrambler 
            // has no mathematical incentive to move players. To ensure a fresh match 
            // feeling, we forcefully increase the churn bounds to a minimum of 40 
            // and maximum of 55 players.
            let t1Mu = 0, t2Mu = 0, t1Count = 0, t2Count = 0;
            const defaultMu = 25.0;
            for (const p of transformedPlayers) {
              const rating = eloMap.get(p.eosID);
              const mu = rating ? rating.mu : defaultMu;
              if (p.teamID === '1') { t1Mu += mu; t1Count++; }
              else if (p.teamID === '2') { t2Mu += mu; t2Count++; }
            }
            const avgT1 = t1Count > 0 ? (t1Mu / t1Count) : defaultMu;
            const avgT2 = t2Count > 0 ? (t2Mu / t2Count) : defaultMu;
            const muDelta = Math.abs(avgT1 - avgT2);

            if (muDelta < 0.4) {
              Logger.verbose('TeamBalancer', 2, `[TeamBalancer] Pre-scramble ELO diff is extremely small (${muDelta.toFixed(2)}μ). Enforcing 40-55 person scramble bound.`);
              minPlayersToMove = 40;
              maxPlayersToMove = 55;
            }

          } catch (err) {
            Logger.verbose('TeamBalancer', 1, `[TeamBalancer] ELO fetch failed, scrambling without ratings: ${err.message}`);
            eloMap = null;
          }
        } else {
          Logger.verbose('TeamBalancer', 2, '[TeamBalancer] EloTracker plugin not found! Scrambling without ELO data.');
        }
      }

      let clanGroups = null;
      if (this.options.enableClanTagGrouping) {
        try {
          clanGroups = extractClanGroups(this.server.players, {
            minSize: this.options.minClanGroupSize,
            maxSize: this.options.maxClanGroupSize,
            maxEditDistance: this.options.clanTagMaxEditDistance,
            caseSensitive: this.options.clanTagCaseSensitive,
            ignoreList: this.options.clanTagIgnoreList
          });
          const tagCount = Object.keys(clanGroups).length;
          if (tagCount > 0) {
            Logger.verbose('TeamBalancer', 2, `[TeamBalancer] Clan tag grouping: extracted ${tagCount} qualifying clan(s).`);
          } else {
            Logger.verbose('TeamBalancer', 2, '[TeamBalancer] Clan tag grouping enabled but no qualifying clans found.');
          }
        } catch (err) {
          Logger.verbose('TeamBalancer', 1, `[TeamBalancer] Clan tag extraction failed, scrambling without clan grouping: ${err.message}`);
          clanGroups = null;
        }
      }

      Logger.verbose('TeamBalancer', 4, `Calling scrambler with ${transformedSquads.length} squads and ${transformedPlayers.length} players`);

      swapPlan = await Scrambler.scrambleTeamsPreservingSquads({
        squads: transformedSquads,
        players: transformedPlayers,
        winStreakTeam: this.winStreakTeam,
        scramblePercentage: this.options.scramblePercentage,
        debug: this.options.debugLogs,
        eloMap,
        minPlayersToMove,
        maxPlayersToMove,
        clanGroups,
        pullEntireSquads: this.options.clanGroupingPullEntireSquads
      });

      // A dry run answers the admin who asked for it, so its plan goes to the admin channel next to
      // their command. Live plans go to the report channel, which is the archive.
      const targetReportChannel = this.discordReportChannel || this.discordChannel;
      const planChannel = isSimulated ? this.discordChannel || targetReportChannel : targetReportChannel;
      if (planChannel && this.options.postScrambleDetails) {
        const embed = await DiscordHelpers.createScrambleDetailsMessage(swapPlan, isSimulated, this, eloMap);
        DiscordHelpers.sendDiscordMessage(planChannel, { embeds: [embed] });
      }

      if (swapPlan && swapPlan.length > 0) {
        Logger.verbose('TeamBalancer', 2, `Dry run: Scrambler returned ${swapPlan.length} player moves (Calculation: ${swapPlan.calculationTime}ms).`);

        if (!isSimulated) {          
           const affectedPlayers = this.server.players
  .filter(p => p.eosID)
  .map(p => ({ eosID: p.eosID, steamID: p.steamID ?? null, name: p.name }));
          this.server.emit('TEAM_BALANCER_SCRAMBLE_EXECUTED', {
            affectedPlayers
          });

          let queuedMoves = 0;
          for (const move of swapPlan) {
            const player = this.server.players.find(p => p.eosID === move.eosID);
            if (!player) {
              Logger.verbose('TeamBalancer', 1, `[executeScramble] Player with eosID ${move.eosID} not found in server.players during move execution`);
              continue;
            }
            
            Logger.verbose('TeamBalancer', 1, `[Attribution] TEAM_BALANCER emitting PLAYER_MOVED_BY_PLUGIN: player=${player.name} (${player.steamID}), sourceTeam=${player.teamID}, targetTeam=${move.targetTeamID}, source='Team-Balancer'`);
            
            this.server.emit('PLAYER_MOVED_BY_PLUGIN', {
              eosID: move.eosID,
              steamID: player.steamID,
              name: player.name,
              sourceTeamID: player.teamID,
              targetTeamID: move.targetTeamID,
              source: 'Team-Balancer',
              timestamp: Date.now()
            });
            
            await this.reliablePlayerMove(move.eosID, move.targetTeamID, isSimulated);
            queuedMoves++;
          }
          await this.waitForScrambleToFinish(this.options.maxScrambleCompletionTime);
          // Only a scramble that queued moves started a session of its own; otherwise the executor
          // still holds the previous scramble's results.
          if (queuedMoves > 0) executionReport = this.swapExecutor.getLastSessionReport();

          const msg = `${this.RconMessages.prefix} ${this.RconMessages.scrambleCompleteMessage.trim()}`;
          Logger.verbose('TeamBalancer', 4, `Broadcasting: "${msg}"`);
          try {
            await this.server.rcon.broadcast(msg);
          } catch (broadcastErr) {
            Logger.verbose('TeamBalancer', 1, `Failed to broadcast scramble complete message: ${broadcastErr.message}`);
          }
          this.mirrorRconToDiscord(msg, 'success');
          const scrambleTimestamp = Date.now();
          this.lastScrambleTime = scrambleTimestamp;
          try {
            const res = await this.db.saveScrambleTime(scrambleTimestamp);
            if (res && res.lastScrambleTime) this.lastScrambleTime = res.lastScrambleTime;
          } catch (err) {
            Logger.verbose('TeamBalancer', 1, `[DB] saveScrambleTime failed: ${err.message}`);
          }
          await this.resetStreak('Post-scramble cleanup');
        } else {
          Logger.verbose('TeamBalancer', 2, `Dry run: Would have queued ${swapPlan.length} player moves.`);
          for (const move of swapPlan) {
            Logger.verbose('TeamBalancer', 4, `  [Dry Run] Player ${move.eosID} to Team ${move.targetTeamID}`);
          }
          Logger.verbose('TeamBalancer', 2, `[Diagnostics] Dry run successful. No players were harmed.`);
          Logger.verbose('TeamBalancer', 2, `${this.RconMessages.prefix} ${this.RconMessages.scrambleCompleteMessage.trim()}`);
        }
      } else {
        Logger.verbose('TeamBalancer', 2, 'Scrambler returned no player moves or an empty plan.');
        
        if (!isSimulated) {
          const msg = `${this.RconMessages.prefix} ${this.RconMessages.scrambleFailedMessage.trim()}`;
          Logger.verbose('TeamBalancer', 4, `Broadcasting: "${msg}"`);
          try {
            await this.server.rcon.broadcast(msg);
          } catch (broadcastErr) {
            Logger.verbose('TeamBalancer', 1, `Failed to broadcast scramble failed message: ${broadcastErr.message}`);
          }
          this.mirrorRconToDiscord(msg, 'warning');
          const targetReportChannel = this.discordReportChannel || this.discordChannel;
          if (targetReportChannel) {
            const embed = DiscordHelpers.buildScrambleFailedEmbed('No valid swap solution found.', swapPlan?.calculationTime || 0, this);
            DiscordHelpers.sendDiscordMessage(targetReportChannel, { embeds: [embed] });
          }
          // Note: We do NOT reset the streak here, as the imbalance likely persists.
        } else {
          Logger.verbose('TeamBalancer', 2, `${this.RconMessages.prefix} ${this.RconMessages.scrambleFailedMessage.trim()}`);
        }
      }

      return true;
    } catch (error) {
    Logger.verbose('TeamBalancer', 1, `[TeamBalancer] Critical error during scramble execution: ${error?.message || error}`);      
      Logger.verbose('TeamBalancer', 4, `Squad data at error:`, JSON.stringify(this.server.squads, null, 2));
      Logger.verbose('TeamBalancer', 4, `Player data at error:`, JSON.stringify(this.server.players, null, 2));      
      
      const targetReportChannel = this.discordReportChannel || this.discordChannel;
      if (targetReportChannel) {
        const embed = DiscordHelpers.buildFatalErrorEmbed(error, 'Scramble Execution', this);
        DiscordHelpers.sendDiscordMessage(targetReportChannel, { embeds: [embed] });
      }

      this.cleanupScrambleTracking();
      await this.resetStreak('Scramble execution failed');
      return false;
    } finally {
      this._scrambleInProgress = false;
      // The countdown that armed this run is consumed by now, whatever the outcome (moves made,
      // empty swap plan, or a throw) — so the pending flag ends here, not in resetStreak. Same
      // helper the other teardown paths use, so "no countdown outstanding" has one meaning.
      this._clearPendingScrambleCountdown();
      if (swapPlan) await this._writeScrambleReport(swapPlan, isSimulated, preScrambleState, executionReport);
      Logger.verbose('TeamBalancer', 4, 'Scramble finished');
    }
  }

  /**
   * Writes one JSON file per scramble, dry runs included, to scrambleReportPath: the plan, the
   * verified execution results of a live run, and the roster before the scramble. An empty path
   * disables it. Never throws: the report is diagnostics and must not fail the scramble.
   */
  async _writeScrambleReport(swapPlan, isSimulated, preScrambleState, execution) {
    if (!this.options.scrambleReportPath) return;
    try {
      const dir = path.resolve(process.cwd(), this.options.scrambleReportPath);
      await fs.promises.mkdir(dir, { recursive: true });
      const now = new Date();
      const report = {
        type: isSimulated ? 'dry-run' : 'live',
        timestamp: now.getTime(),
        isoTimestamp: now.toISOString(),
        layerName: this.layerNameCached || 'Unknown',
        gamemode: this.gameModeCached || 'Unknown',
        calculationTime: swapPlan.calculationTime || 0,
        totalMovesInPlan: swapPlan.length,
        plan: swapPlan.map((m) => ({ eosID: m.eosID, targetTeamID: m.targetTeamID })),
        execution: execution || null,
        preScrambleState
      };
      const file = path.join(dir, `scramble-report-${report.isoTimestamp.replace(/[:.]/g, '-')}.json`);
      await fs.promises.writeFile(file, JSON.stringify(report, null, 2));
      Logger.verbose('TeamBalancer', 2, `[ScrambleReport] Written to ${file}`);
    } catch (err) {
      Logger.verbose('TeamBalancer', 1, `[ScrambleReport] Failed to write: ${err.message}`);
    }
  }

  /**
   * Tears down an armed scramble countdown. The timer handle and _scramblePending are one unit —
   * clearing the flag alone leaves the timer running, and it then fires into a round it was never
   * armed for. Returns true if a countdown was actually still armed.
   */
  _clearPendingScrambleCountdown() {
    const wasArmed = !!this._scrambleCountdownTimeout;
    if (wasArmed) {
      clearTimeout(this._scrambleCountdownTimeout);
      this._scrambleCountdownTimeout = null;
    }
    this._scramblePending = false;
    return wasArmed;
  }

  async cancelPendingScramble(steamID, player = null, isAutomatic = false) {
    if (!this._scramblePending) {
      return false;
    }

    if (this._scrambleInProgress) {
      if (!isAutomatic) {
        const adminName = player?.name || steamID;
        Logger.verbose('TeamBalancer', 2, `[TeamBalancer] ${adminName} attempted to cancel scramble, but it's already executing`);
      }
      return false;
    }

    this._clearPendingScrambleCountdown();

    const adminName = player?.name || steamID; // Prioritize player name
    const cancelReason = isAutomatic ? 'automatically' : `by admin ${adminName}`;

    Logger.verbose('TeamBalancer', 2, `[TeamBalancer] Scramble countdown cancelled ${cancelReason}`);

      if (!isAutomatic) {
      const msg = `${this.RconMessages.prefix} Scramble cancelled by admin.`;
      Logger.verbose('TeamBalancer', 4, `Broadcasting: "${msg}"`);
      try {
        await this.server.rcon.broadcast(msg);
      } catch (err) {
        Logger.verbose('TeamBalancer', 1, `Failed to broadcast scramble cancellation message: ${err.message}`);
      }
      this.mirrorRconToDiscord(msg, 'info');
    }

    return true;
  }

  async waitForScrambleToFinish(timeoutMs = 10000, intervalMs = 100) {
    if (this.swapExecutor) {
      await this.swapExecutor.waitForCompletion(timeoutMs, intervalMs);
    } else {
      Logger.verbose('TeamBalancer', 4, 'No swapExecutor present; nothing to wait for.');
    }
    Logger.verbose('TeamBalancer', 4, 'All player moves processed or timeout reached.');
  }
  
  async reliablePlayerMove(eosID, targetTeamID, isSimulated = false) {
    if (isSimulated) {
      Logger.verbose('TeamBalancer', 4, `[Dry Run] Would queue player move for ${eosID} to team ${targetTeamID}`);
      return;
    }

    return this.swapExecutor.queueMove(eosID, targetTeamID, isSimulated);
  }

  cleanupScrambleTracking() {
    if (this.swapExecutor) {
      this.swapExecutor.cleanup();
    }
    this._scrambleInProgress = false;
  }

  async mirrorRconToDiscord(message, type = 'info') {
    const targetReportChannel = this.discordReportChannel || this.discordChannel;
    if (!targetReportChannel || !this.options.mirrorRconBroadcasts) return;

    if (!message || typeof message !== 'string' || message.trim() === '') {
      Logger.verbose('TeamBalancer', 1, `[Discord] Attempted to mirror empty/invalid message: ${message}`);
      return;
    }

    const colors = {
      info: '#3498db',
      success: '#2ecc71',
      warning: '#f39c12',
      error: '#e74c3c',
      scramble: '#9b59b6'
    };

    try {
      const embed = {
        color: parseInt((colors[type] || colors.info).replace('#', ''), 16),
        description: `📢 **Server Broadcast**\n${message}`,
        timestamp: new Date().toISOString()
      };
      DiscordHelpers.sendDiscordMessage(targetReportChannel, { embeds: [embed] });
    } catch (err) {
      Logger.verbose('TeamBalancer', 1, `[Discord] Mirror failed: ${err.message}`);
    }
  }
}