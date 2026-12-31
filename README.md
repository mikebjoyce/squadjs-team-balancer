# Team Balancer Plugin v3.2.2

**SquadJS Plugin for Fair Match Enforcement**

## Overview

Tracks dominant win streaks and rebalances teams using a squad-preserving scramble algorithm. Designed for Squad servers to avoid steamrolling, reduce churn, and maintain match fairness over time.

Scramble execution swaps entire squads or unassigned players, balancing team sizes while respecting the 50-player cap and preserving squad cohesion. Squads are never broken open to hit a balance target — a slightly uneven team is preferred over a split friend group. Includes dry-run mode and configurable thresholds.

---

> [!IMPORTANT]
> **This repository has moved.** Active development (S³-integrated) continues at the monorepo:
> **[squadjs-slackers-suite](https://github.com/mikebjoyce/squadjs-slackers-suite)**
>
> The `legacy` branch here is the **pre-S³** line — maintained for users who don't run S³.
> The `main` branch (and any S³-integration branch) is superseded by the monorepo copy.
> For new installations, use the monorepo's [install script](https://github.com/mikebjoyce/squadjs-slackers-suite) instead.

---

## Core Features

* **Dual Win Streak Tracking**:
  - **Dominant Win Streaks**: Tracks wins that meet ticket margin thresholds (default: 150+ tickets). Triggers scramble after X dominant wins (default: 2).
  - **Consecutive Win Streaks**: Tracks ANY consecutive wins regardless of margin. Optional secondary trigger (default: disabled). Useful for preventing prolonged one-sided matches even when margins are close.

* **Single-Round Scramble**: Optional "Mercy Rule" to scramble immediately after a single game with extreme ticket disparity.

* **Seed Auto-Scramble**: Automatically scrambles teams at the end of a Seed round, ensuring balanced teams as the server fills up.

* **ELO-Weighted Balancing**: Optional integration with EloTracker. When `useEloForBalance` is enabled, the scoring function switches to an ELO-weighted branch: a composite penalty (50% Mean ELO diff + 50% Top-15 ELO diff) + veteran parity penalty + numerical balance. The standard heuristic penalties (churn, anchor, cohesion, infantry overload) are replaced entirely, not supplemented.

* **Discord Integration**: Administer the plugin via Discord, mirror RCON broadcasts, and view detailed swap plans.

* **Multi-Mode Logic**: Distinct dominance thresholds for Standard (RAAS/AAS) and Invasion game modes.

* **Squad-Preserving Algorithm**: Calculates optimal moves to balance teams while keeping squads together.

* **Dry-Run & Diagnostics**: Run simulation scrambles and self-diagnostics to verify plugin health without affecting gameplay.

* **Reliable Execution**: Handles RCON command retries and timeouts to ensure players are moved successfully.

* **Customizable Messaging**: Options for RCON warnings, win streak broadcasts, and generic team naming.

* **Switch Plugin Integration**: Fires `TEAM_BALANCER_SCRAMBLE_EXECUTED` event for integration with compatible plugins.

---

## Recommended Plugins

### EloTracker

**[squadjs-elo-tracker](https://github.com/mikebjoyce/squadjs-elo-tracker)**

Tracks per-player TrueSkill ratings (μ/σ) across rounds. When `useEloForBalance` is enabled, its scoring function switches to an ELO-weighted branch. It pulls live mu ratings and regular player counts from EloTracker at scramble time, evaluating a composite ELO difference (Mean and Top-15 players), veteran parity, and numerical balance (replacing its standard heuristic penalties). This prevents skill stacks from reforming after a scramble.

**Why this matters**: Numerical balance alone can still produce lopsided matches if high-skill players cluster on one side. ELO-aware balancing distributes skill more evenly alongside headcount.

**Setup**: Install EloTracker alongside TeamBalancer and set `"useEloForBalance": true`. No additional wiring is needed — TeamBalancer finds the EloTracker instance automatically at runtime. If EloTracker is absent or its cache is empty, TeamBalancer falls back to pure numerical balance silently.

---

### Switch Plugin (TeamBalancer-Aware Fork)

**[squadjs-switch-teambalancer-aware](https://github.com/mikebjoyce/squadjs-switch-teambalancer-aware)**

Prevents players from changing teams immediately after a scramble. When TeamBalancer executes a scramble, it fires the `TEAM_BALANCER_SCRAMBLE_EXECUTED` event. The Switch plugin listens for this event and automatically locks all players from switching teams for a configurable duration (default: 20 minutes).

**Why this matters**: Without this plugin, players moved during a scramble can immediately switch back to their original team, defeating the purpose of team balancing.

**Setup**: Install the Switch plugin alongside TeamBalancer. No additional configuration needed — the event integration is automatic.

---

## Scramble Algorithm (Optimal Exhaustive Search)

Runs a single-phase exhaustive search over 2000 randomized candidate plans and keeps the best-scoring one. Every move is a whole-squad move — there is no escalation tier that breaks a squad open, so a plan that cannot be reached with intact squads is simply not reached.

* **Data Prep**: Normalizes squad snapshots and treats unassigned players as individual "pseudo-squads" for maximum movement flexibility.

* **Target Calc**: Computes ideal player swap targets (default 50% churn) adjusted by current team population deltas.

* **Squad-Level Search (2000 Iterations)**: Each iteration reshuffles both teams' candidate lists and picks squads to swap until the churn target is met, with a 3-player grace so a squad that slightly overshoots still qualifies. The atoms are whole squads, unassigned players (size-1 pseudo-squads), and — with Clan Tag Grouping on — virtual clan squads. All 2000 iterations work the same way; nothing is decomposed at any stage.

* **ELO Integration (Optional)**: When ELO data is available, the scrambler uses a dedicated ELO-weighted scoring branch (composite Mean/Top-15 ELO diff + veteran parity + numerical balance). Standard heuristic penalties like churn, anchor rules, and cohesion weights are disabled in favor of ELO parity.

* **Identity Preservation**: In heuristic (non-ELO) mode, a penalty discourages moving more than 2 large infantry squads from a single team per scramble.

* **Cap Enforcement**: A final corrective pass trims teams over the cap using unassigned players only — never squad members, never clan members. If no eligible unassigned player is left, the overage is tolerated and logged rather than breaking a squad.

### Performance Benchmarks
* **Execution Time**: ~30ms average per search (2500-run bulk test, exhaustive 2000-attempt pass).
* **Balance Success**: 100% of runs land within 1 player without clan grouping. With clan grouping on, ~97% land within 2 — clan cohesion is a hard constraint and can rule out the otherwise perfect split.
* **Cohesion**: No squad is ever split, locked or not, and no clan group ever ends up on both teams.

### Clan Tag Grouping (Optional)

When `enableClanTagGrouping` is on, the scrambler keeps players who share a clan tag (e.g. `[ABC]`) and are already on the same team together when shuffling.

**How it works**:

* **Tag detection**: Player names are scanned for a leading clan tag via a five-strategy detector (ported from [squadjs-elo-tracker](https://github.com/mikebjoyce/squadjs-elo-tracker)), tried in order: bracket pairs (`[TAG]`, `【TAG】`, `╔TAG╗`), explicit separators (`TAG | Name`, `TAG // Name`), 2+ space gap, short ASCII ALL-CAPS (`KM Lookout`), and a bare-prefix fallback for Unicode/mixed-case prefixes (`KΛZ Korven`). Names with no visible tag/name boundary (e.g. `ABCJohnSmith`) yield no group.
* **Matching**: Case-sensitive by default. Set `clanTagCaseSensitive: false` to normalize via NFD-decompose, lookalike mapping (`λ`→`a`, `я`→`r`, …), and uppercase, collapsing variants like `[Café]` / `[CAFE]` / `[CΛFE]`. Tags within `clanTagMaxEditDistance` Levenshtein distance are iteratively merged so transitive matches (`[AAA] ↔ [AAB] ↔ [ABB]`) collapse into one group.
* **Virtual squads**: Per team, clan members are folded into a virtual squad anchored on the squad already holding the most clan members (tiebreak: larger size, lower ID). `clanGroupingPullEntireSquads` toggles whether non-clan teammates travel along (default: only clan members are pulled).
* **Overlapping clans**: Clans sitting in disjoint squads get one virtual squad each. Clans that share a squad merge into a single unit that moves as a whole — pulling one clan's members back out of another clan's virtual squad would break the very cohesion the grouping exists to provide.
* **Cohesion guarantee**: A candidate plan that would place one clan group on both teams is rejected outright (score = `Infinity`), in ELO and heuristic mode alike. This is a hard constraint rather than a preference: it can cost a player or two of numerical balance, and that is the intended trade-off.

**Cross-team clans are intentionally not consolidated** — if a clan starts split across teams, each side is treated independently.

**In the Discord report**, every unit the scrambler moves is one block, naming each clan tag merged into it, its anchor squad (`⚓`) when the unit spans several in-game squads, and each player's original squad — `◆` for players carrying one of the block's tags, `◇` for the ones pulled along:

```text
Virtual Squad: [3DP] + [KMP] 6p · Ø27.5μ · 6★ · ⚓Alpha
  30.0★  ◆ Alpha     [3DP] Sparrow
  28.0★  ◇ Alpha     Halloway
  27.0★  ◆ Bravo     KMP | Okonkwo
```

Add to your `config.json`:

```json
"connectors": {
  "sqlite": {
    "dialect": "sqlite",
    "storage": "squad-server.sqlite"
  },
  //"mysql": {
  //  "dialect": "mysql",
  //  "host": "localhost",
  //  "port": 3306,
  //  "username": "squad",
  //  "password": "password",
  //  "database": "squad_db"
  //},
  //"postgres": {
  //  "dialect": "postgres",
  //  "host": "localhost",
  //  "port": 5432,
  //  "username": "squad",
  //  "password": "password",
  //  "database": "squad_db"
  //},
  "discord": {
    "connector": "discord",
    "token": "YOUR_BOT_TOKEN"
  }
},

{
  "plugin": "TeamBalancer",
  "enabled": true,
  "database": "sqlite",
  "enableWinStreakTracking": true,
  "ignoredGameModes": ["Seed", "Jensen"],
  "enableSeedAutoScramble": true,
  "seedScrambleAnnouncementDelay": 5,
  "maxWinStreak": 2,
  "maxConsecutiveWinsWithoutThreshold": 3,
  "enableSingleRoundScramble": true,
  "singleRoundScrambleThreshold": 200,
  "minTicketsToCountAsDominantWin": 150,
  "invasionAttackTeamThreshold": 300,
  "invasionDefenceTeamThreshold": 500,
  "tcDominantThreshold": null,
  "tcSingleRoundScrambleThreshold": null,
   "scrambleAnnouncementDelay": 25,
   "scramblePercentage": 0.5,
   "enableClanTagGrouping": false,
   "minClanGroupSize": 2,
   "maxClanGroupSize": 18,
   "clanTagMaxEditDistance": 1,
   "clanTagCaseSensitive": true,
   "clanGroupingPullEntireSquads": false,
   "clanTagIgnoreList": [],
   "changeTeamRetryInterval": 100,
  "maxScrambleCompletionTime": 15000,
  "showWinStreakMessages": true,
  "warnOnSwap": true,
  "useGenericTeamNamesInBroadcasts": false,
  "requireScrambleConfirmation": true,
  "scrambleConfirmationTimeout": 60,
  "discordClient": "discord",
  "discordAdminChannelID": "",
  "discordReportChannelID": "",
  "discordAdminRoleIDs": [],
  "mirrorRconBroadcasts": true,
  "postScrambleDetails": true,
  "useEloForBalance": true,
  "devMode": false,
   "reportLogPath": "team-balancer-reports.jsonl",
   "enableDatabaseLogging": true,
   "scrambleReportPath": ""
}
```

**Database Options:** The `"database"` option should match a connector name from above. Use `"sqlite"` for file-based storage (default), `"mysql"` for MySQL, or `"postgres"` for PostgreSQL. Any Sequelize-compatible backend is supported.

**File Placement**: Move the project files into your SquadJS directory's squad-server folder.

```
squad-server/
├── plugins/
│   └── team-balancer.js
├── utils/
│   ├── tb-scrambler.js
│   ├── tb-clan-grouping.js
│   ├── tb-database.js
│   ├── tb-commands.js
│   ├── tb-diagnostics.js
│   ├── tb-discord-helpers.js
│   └── tb-swap-executor.js
└── testing/ (optional)
    ├── scrambler-test-runner.js
    ├── test-cross-clan-squad-collision.js
    ├── embed-format-test.js
    ├── historical-scramble-test.js
    ├── historical-elo-backbone-test.js
    ├── plugin-logic-test-runner.js
    ├── elo-integration-test.js
    └── mock-data-generator.js
```

---

## Commands

```text
Public Commands:
!teambalancer                  → View current win streak and status.

Admin Commands:
!teambalancer status           → View win streak and plugin status.
!teambalancer diag             → Run self-diagnostics (DB check + live scramble sim).
!teambalancer on               → Enable win streak tracking + seed auto-scramble.
!teambalancer off              → Disable win streak tracking + seed auto-scramble.
!teambalancer export           → Export the round reports JSONL file.
!teambalancer clear            → Clear the round reports log file.
!teambalancer help             → List available commands.

!scramble                      → Manually trigger scramble with countdown (mid-round).
!scramble now                  → Immediate scramble (no countdown, mid-round).
!scramble matchend [seconds]   → Trigger scramble at the end of the current round. Optional: delay after round end
                                 (3-120), overrides scrambleAnnouncementDelay for this one scramble.
!scramble dry                  → Dry-run scramble (simulation only).
!scramble confirm              → Confirm a pending scramble request.
!scramble cancel               → Cancel a pending or scheduled scramble.
```

---

## Configuration Options

```text
Core Settings:
database                            - Sequelize database connector (SQLite, MySQL, PostgreSQL, etc.). Defaults to 'sqlite' if unspecified.
enableWinStreakTracking              - Enable/disable automatic win streak tracking.
ignoredGameModes                    - Game modes or map names excluded from win streak tracking (default: ["Seed", "Jensen"]).
enableSeedAutoScramble              - Auto-scramble teams at the end of a Seed round (default: true). Independent of enableWinStreakTracking, but stopped by !teambalancer off.
seedScrambleAnnouncementDelay       - Countdown for the seed auto-scramble only, in seconds (default: 5, minimum 3). Separate from scrambleAnnouncementDelay because the window before the map change is much shorter after a Seed round.

Win Streak:
maxWinStreak                        - Dominant wins in a row to trigger scramble (default: 2).
maxConsecutiveWinsWithoutThreshold  - Any consecutive wins to trigger scramble; 0 = disabled (default: 3).
enableSingleRoundScramble           - Scramble after a single round with extreme ticket margin (default: true).
singleRoundScrambleThreshold        - Ticket margin for single-round trigger (default: 200).
minTicketsToCountAsDominantWin      - Min ticket diff for a dominant win in Standard modes (default: 150).
invasionAttackTeamThreshold         - Ticket diff for Invasion attackers to count as dominant (default: 300).
invasionDefenceTeamThreshold        - Ticket diff for Invasion defenders to count as dominant (default: 500).
tcDominantThreshold                 - Ticket diff for a dominant win on Territory Control (default: null = minTicketsToCountAsDominantWin). Also sets the TC stomp cutoff at 1.5x.
tcSingleRoundScrambleThreshold      - Single-round scramble margin on Territory Control (default: null = singleRoundScrambleThreshold). Raised to the TC dominant threshold + 50 at startup if it would sit at or below it.

Scramble Execution:
scrambleAnnouncementDelay           - Seconds before scramble executes after announcement (default: 25).
scramblePercentage                  - Fraction of players to move (default: 0.5).
changeTeamRetryInterval             - RCON retry interval in ms (default: 100).
maxScrambleCompletionTime           - Max time in ms for all swaps to complete (default: 15000).
warnOnSwap                          - RCON warn players when swapped.
requireScrambleConfirmation         - Require !scramble confirm before executing manual scrambles.
scrambleConfirmationTimeout         - Seconds to wait for confirmation (default: 60).

Messaging & Display:
showWinStreakMessages                - Broadcast win streak updates after each round.
useGenericTeamNamesInBroadcasts     - Use "Team 1"/"Team 2" instead of faction names.

Discord Integration:
discordClient                       - Discord connector name.
discordAdminChannelID               - Channel for admin commands.
discordReportChannelID              - Channel for automated reports (win streaks, scramble plans, errors). Defaults to admin channel if unset.
discordAdminRoleIDs                 - Array of Role IDs required for Discord admin commands (empty = all in channel).
mirrorRconBroadcasts                - Mirror RCON broadcasts to Discord.
postScrambleDetails                 - Post detailed swap plan to Discord after scramble. Live plans go to the report channel, dry-run plans to the admin channel.

Clan Tag Grouping:
enableClanTagGrouping               - Keep players sharing a clan tag (e.g. [ABC]) together when they are on the same team during a scramble (default: false).
minClanGroupSize                    - Min total members of a clan tag to be considered for grouping (default: 2).
maxClanGroupSize                    - Max total members of a clan tag to be considered for grouping; larger clans are ignored (default: 18).
clanTagMaxEditDistance              - Max Levenshtein edit distance to merge similar clan tags (e.g. [CLAN]+[CLAM] at distance 1). 0 = exact match only (default: 1).
clanTagCaseSensitive                - When true (default), tags are grouped by the raw extracted prefix verbatim ([CLAN] and [clan] are different). When false, tags are normalized via NFD + gamer-character map (λ→a, я→r, etc.) + non-alphanumeric strip + uppercase, so [Café]/[CAFE]/[CΛFE] all collapse into one group.
clanGroupingPullEntireSquads        - When true, contributing squads merge wholesale into the virtual clan squad (non-clan teammates travel with their clan members). When false (default), only clan members are pulled into the anchor squad.
clanTagIgnoreList                   - Clan tags to exclude from clan grouping entirely (default: []).

Advanced:
useEloForBalance                    - Weight scrambles by EloTracker mu ratings (default: true). Requires EloTracker plugin. Falls back to numerical balance if EloTracker is absent.

Dev:
devMode                             - Allow commands from any player regardless of admin status.
reportLogPath                       - Path to the JSONL log file for round reports (default: 'team-balancer-reports.jsonl').
enableDatabaseLogging               - If true, round reports are also written to the database in addition to the JSONL log (default: true).
scrambleReportPath                  - Directory for one JSON report per scramble, dry runs included: the plan, the verified execution results of a live run, and the roster before the scramble (default: '' = off). Set e.g. 'TeamBalancerScrambleReports/' (relative to the SquadJS working directory) to opt in. The files hold player names and SteamIDs and are never rotated.
```

---

## Game Mode Support

- **RAAS / AAS**: Uses `minTicketsToCountAsDominantWin` threshold.
- **Invasion**: Uses separate thresholds for attackers (`invasionAttackTeamThreshold`) and defenders (`invasionDefenceTeamThreshold`).
- **Territory Control**: Symmetric, so both teams are judged on one number: `tcDominantThreshold` (stomp cutoff derived at 1.5x) and `tcSingleRoundScrambleThreshold` for the single-round scramble. Both default to `null`, which keeps the RAAS/AAS values; set them once you know what a lopsided TC round looks like on your server.
- **Seed**: Excluded from win streak tracking. Optional auto-scramble at round end via `enableSeedAutoScramble`, independent of `enableWinStreakTracking` — that option is about streaks and never governed seeding — and it fires even when the round ends without a winner (an admin switching the layer mid-seed). `!teambalancer off` does stop it: that toggle is the admin kill switch, and it is the runtime way to disarm the trigger without a restart. Two conditions still apply: "Seed" must be in `ignoredGameModes` — take it out and Seed rounds are evaluated like any other mode instead — and the round's own layer must have resolved, since the fallback to the last known layer is too weak a basis for shuffling teams. This trigger runs on its own countdown, `seedScrambleAnnouncementDelay` (default 5s), not the global `scrambleAnnouncementDelay` — the gap between a Seed round ending and the map change is much shorter.
- **Unknown layer**: A round that ends before any layer has resolved since startup — so there is no previous layer to fall back on either — is not evaluated. The same goes for a layer that arrived without name and gamemode (logged as `Unknown`). It could be a Seed round, so the win streak is left unchanged rather than counted or reset.
- Other modes and map names can be excluded via `ignoredGameModes`.

---

## Win Tracking Systems

The plugin operates two independent win tracking systems that can each trigger scrambles:

### Dominant Win Streaks (Primary)
Tracks wins where the victor exceeded configured ticket margin thresholds:
- **Standard modes (RAAS/AAS)**: `minTicketsToCountAsDominantWin` (default: 150)
- **Invasion mode**: Separate thresholds for attackers (`invasionAttackTeamThreshold`: 300) and defenders (`invasionDefenceTeamThreshold`: 500)
- **Territory Control**: `tcDominantThreshold` (default `null` → the Standard value)

A scramble triggers when one team achieves `maxWinStreak` dominant victories in a row (default: 2).

**Use case**: Prevents sustained one-sided stomps where skill or strategy gap is clear.

### Consecutive Win Streaks (Secondary — Optional)
Tracks ANY consecutive wins regardless of ticket margin. Controlled via `maxConsecutiveWinsWithoutThreshold`:
- **Set to 0** (default): Feature disabled.
- **Set to X > 0**: Triggers scramble after X consecutive wins, even if margins were close.

**Use case**: Prevents prolonged one-sided outcomes across matches with consistent but narrow victories.

**Independence**: Both systems track simultaneously. Either can trigger a scramble independently. Resets are also independent — a dominant streak can reset while the consecutive streak continues, and vice versa.

**Example**:
```json
"maxWinStreak": 2,
"maxConsecutiveWinsWithoutThreshold": 5,
"minTicketsToCountAsDominantWin": 150
```
Scrambles trigger if one team either wins 2 rounds with 150+ ticket margins, or wins 5 rounds in a row at any margin.

---

## Diagnostics

`!teambalancer diag` runs and reports:

- **DB Connectivity**: Read/write/restore cycle against the live database.
- **DB Concurrency**: Parallel write stress test — runs 5 simultaneous increments and verifies the final count matches committed transactions.
- **Live Scramble Sim**: Dry-run scramble against the current server population.
- **Plugin Status**: Version, ready state, and active configuration.
- **Population Snapshot**: Player and squad counts, team sizes, unassigned players.

In game the report arrives as three short warn pages (results and streaks, live state, configuration), about 5.5 seconds apart, since Squad shows one admin warn at a time. The Discord embeds are posted first.

---

## Logging and Monitoring

- **Console Output**: All major actions logged via SquadJS Logger.
- **Player Warnings**: Optional RCON warnings sent to swapped players.
- **Discord Output**: Win streak updates, scramble plans, execution summaries, and error reports.

---

## Critical Server Configuration

For a scramble to succeed, **all team-swap calculations and RCON commands must complete before Faction Voting begins**. The game engine blocks team changes once faction voting starts.

**File:** `SquadServer/SquadGame/ServerConfig/Server.cfg`

```cfg
// How long the scoreboard displays before moving to map voting
TimeBeforeVote=45
```

### Recommended Timing

| Setting | Value |
|---|---|
| `scrambleAnnouncementDelay` | 30s |
| `TimeBeforeVote` | 45s (minimum) |

**How the phases and timers interact:**

1. **T+0s** — Round ends. The Scoreboard appears. The server starts the `TimeBeforeVote` countdown. TeamBalancer starts the `scrambleAnnouncementDelay` timer.
2. **T+30s** — Plugin delay expires. TeamBalancer runs its scramble calculations and executes RCON moves (this process is fast, but not instant). *This 30-second delay exists intentionally to give players time to debrief with their squad and give commendations before being moved.*
3. **T+45s** — `TimeBeforeVote` expires. Map Voting begins on the scoreboard. **Players can still be safely swapped during Map Voting.**
4. **T+X** — Map Voting ends and Faction Voting begins. **Team changes are now locked by the game engine.**

> [!IMPORTANT]
> Ensure your `scrambleAnnouncementDelay` gives the plugin enough time to calculate and execute all swaps before the Map Voting phase concludes. If the plugin is still executing when Faction Voting begins, the remaining players will not be swapped successfully.

**Seed rounds run on a shorter clock.** The window between a Seed round ending and the next map loading can be far shorter than the timings above, which is why the seed auto-scramble has its own `seedScrambleAnnouncementDelay` (default 5s, minimum 3s) instead of the global 25s/30s value. This matters because a countdown that has not fired by the time `NEW_GAME` arrives is discarded outright — teams are freshly assigned at that point, so firing into the new round would scramble the wrong one. Too long a seed delay therefore does not merely delay the scramble, it cancels it. If your seed rounds still end without a scramble, lower this value further.

---

## Author

**Slacker**
```
Discord: `real_slacker`
GitHub:  https://github.com/mikebjoyce
```

---

*Built for SquadJS*
