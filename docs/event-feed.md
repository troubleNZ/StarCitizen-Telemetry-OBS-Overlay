# What the game log actually records about missions, and what it does not

The catalogue `feedFor` in `src/game-log.ts` reads, and the row words in
`public/control/console.js` (`FEED_WORDS`) draw from. Every number here is a count taken against
real logs, not against anything this tool invented. Two censuses are in this file:

- the sample `test/Game.log` — 1,840,326 B, 8,265 lines, one session on 2026-12-27 from
  21:20:18 to 22:06:20 — a stand-in for *location* only, one flight,
- **18 real logs** in `/home/trbl/shared/logsample` — files named for sessions on 2026-12-23 to
  2026-12-28, whose own stamps run `<2026-12-22T23:35:26.287Z>` to
  `<2026-12-28T00:02:43.997Z>`, 106,588 lines in 24,111,328 B. Eight different player handles
  appear in them — `TroubleshooterNZ` in every session, seven others as a `killer '…'` or a
  `player:…` only — plus three machine ids in a handle position (`AIModule_Unmanned_PU_…`, two
  ships' own names). Counted by the scripts in `/tmp/opencode/pptest/census-*.{mjs,txt}`. Their
  results are the section under the same name, and the three reader shapes they alone proved
  are already shipped in `feedFor`.

---

## The tags that carry mission truth, and their counts

| What the line says | Tag / marker the game wrote | Seen in the sample |
| --- | --- | --- |
| A SHUD notice — a contract accepted, a zone's rules, a channel, a reward | `SHUDEvent_OnNotification` | 23 |
| The repeating restatement of a notification item | `<UpdateNotificationItem>` inside those lines | 69 |
| An objective the game created or restated, with its state | `ObjectiveUpserted` | 9 |
| A phase of the mission becoming active | `CMissionLogEntry::UpdateActiveObjective` | 8 |
| A mission started (its comms line) | `CSCPlayerMissionLog::MissionStartCommsNotification` | 1 |
| A mission ended | `MissionEnded` / `<EndMission>` | 1 each |
| The mission's own identity | `mission_id`, `MissionId: [uuid]`, `MissionId[uuid]` | — |
| An inventory token moved, medical compartment | `Inventory Token Flow` | 73 lines, 8 of them naming a `_Medical` compartment |

State vocabularies seen, verbatim: `MISSION_OBJECTIVE_STATE_INPROGRESS` ×8,
`MISSION_OBJECTIVE_STATE_COMPLETED` ×1, `MISSION_STATE_COMPLETED` ×1. An `ObjectiveUpserted`
line is either a new objective (`created 1` ×2) or a restatement of one already in progress
(`created 0` ×7) — the second is not a new task, so it is a different row.

## What the reader does with each shape

The reader is `feedFor` in `src/game-log.ts`; the row words are `FEED_WORDS` in
`public/control/console.js`, one code each. One shape each, and the words in bold are what the
page prints:

- SHUD `Contract Accepted: <title> - (<who offered it>)` → **contract accepted**, labelled with
  the title alone and, when the same notice carried an `<EM4>[…]</EM4>`, its text
  `reputation reward: <amount>`. The one in the sample offered 50 Rep on `Cease and Desist`, so
  that reward belongs to the contract's own row — the card's `Rewards named` count is a
  different shape and reads 0 for this session.
- `CSCPlayerMissionLog::MissionStartCommsNotification` → **mission started**, keeping the
  mission and contract ids the line names.
- `MissionEnded` / `<EndMission>` and the state it reached (`mission_state …` or
  `CompletionType[…]`) → **mission ended**, labelled `completed` or `failed` from the game's own
  words. The state arrives in mixed case (`MISSION_STATE_COMPLETED`), so the match is made on the
  lower-cased word — a real bug this pass found and fixed, since an exact-case match left a
  completed mission with no label.
- `ObjectiveUpserted`: `state …COMPLETED` → **objective complete**, `…FAILED`/`…ABANDON` →
  **objective failed**, any other state with `created 1` → **objective seen** (no label — the
  services name the objective, the HUD never showed it). `created 0` restates an objective the
  player is already in, and that is bookkeeping: it makes **no row**. The sample wrote nine —
  two new, seven restatements — and one of the nine reached `COMPLETED`.
- SHUD `New Objective: <words>` → **objective set**, labelled with the game's own words.
- SHUD `Objective Complete:` / `Objective Failed:` → **objective complete** / **objective failed**
  labelled with what the HUD showed. This sample wrote neither line.
- `CMissionLogEntry::UpdateActiveObjective`: `id=phase_…` → **mission phase**, the id kept **with
  its `phase_` prefix** (dropping it was the second real bug found here); a plain id →
  **objective updated**. The sample wrote eight: seven plain ids and one phase.
- SHUD `Entering`/`Entered`/`Leaving`/`Left <zone> - <warning>` → **zone**, labelled with the
  zone's name and quoting the game's own warning (`Combat Prohibited`) as its text.
- SHUD `channel '<name>'` → **channel**, labelled with the channel. The `<UpdateNotificationItem>`
  repeats of a notice are never read a second time.
- A bare `<EM4>[…]` on a notice that is not a contract → **reward**. This sample has none.
- `<Inventory Token Flow>` naming a `_Medical` compartment → **medical bay**, whose text is the
  compartment's own name. Nothing is called an injury: the sample's medical lines are the ship
  moving an item.
- `Contract Changed: <title>` → **contract changed**. In the reader because the accepted form is
  its neighbour, never because this sample wrote one.

A line none of this recognises returns `null` — **no row**. Unknown tags are never folded into
a vague "notice", which is why a quiet session's list is short rather than padded.

## The 18 real logs — what real sessions actually write

Counts are taken over the 18 files in `/home/trbl/shared/logsample` (157,897 B to 5,436,371 B
each, 24,111,328 B and 106,588 lines in total). A "shape" is a whole line, quoted exactly as a
log wrote it; a count is that shape's occurrences. This is the only census that has ever seen
more than one flight, so everything the sample above could only claim as *possible* is claimed
here as *seen*.

### Shapes worth a row, and their counts

| Shape the game wrote | Lines | Files |
| --- | --- | --- |
| `<Vehicle Destroyed>` | 16 | 5 |
| `[EASpawn] ScheduleRespawn` | 5 | 4 |
| `[EASpawn] PerformRespawn` | 4 | 3 |
| `<Inventory Token Flow>` naming a Medical compartment | 10 | 2 |
| `<Inventory Token Flow>` in total | 458 | 9 |
| `[EASpawn] SpawnStateTransition` | 16 | 3 |
| `[EASpawn] ReviveAllPlayers` | 5 | 4 |

`<Vehicle Destroyed>` breaks down honestly: **12 `reason [Collision]`, 4 `reason [SelfDestruct]`**,
every one `level [0] -> [2]`, and a `killer '…'` on all 16 — the killer is sometimes another
player's handle, sometimes an NPC or another ship (`AIModule_Unmanned_PU_SecurityNetwork_…`,
`ANVL_C8R_Pisces_…`), and once the ship naming itself (`ARGO_SRV_1034368058538` killed by
`ARGO_SRV_1034368058538`, a self-destruct). The classes seen are `DRAK_Clipper` ×2,
`RSI_Constellation_Mk5_Centaurus` ×2, `RSI_Skylark` ×2, and one each of `RSI_Scorpius`,
`RSI_Polaris`, `ANVL_Paladin`, `CNOU_HoverQuad`, `MISC_Fury`, `RSI_Ursa_Medivac`, `ARGO_RAFT`,
`MISC_Prospector_BTALA`, `RSI_Constellation_Phoenix_GS`, `ARGO_SRV`. Verbatim, the two reasons:

```
<2026-12-23T03:42:44.395Z> [Notice] <Vehicle Destroyed> Vehicle 'DRAK_Clipper_1016950899256' [1016950899256] class 'DRAK_Clipper' (owner player [204755745570], driver [0]) destroyed: reason [SelfDestruct] level [0] -> [2] flags [2022] killer 'TroubleshooterNZ' [204755745570] authority [0] [Team_CGP4][Vehicle]
<2026-12-23T06:26:06.189Z> [Notice] <Vehicle Destroyed> Vehicle 'RSI_Scorpius_1016951052600' [1016951052600] class 'RSI_Scorpius' (owner player [990710855851], driver [0]) destroyed: reason [Collision] level [0] -> [2] flags [4066] killer 'DeanTheMeen' [990710855851] authority [0] [Team_CGP4][Vehicle]
```

The reader's three new shapes — the only ones added to `feedFor` because of this census, and the
only three a real session is known to write that the sample never did:

- `<Vehicle Destroyed>` → **ship destroyed**, labelled with the ship's `class '…'` (falling back to
  the vehicle's own name when the class is empty), text `the game's own reason: Collision` and,
  when the line named one, `— killer: DeanTheMeen`. The name is the game's own `killer '…'`
  string, whatever it turned out to be.
- `[EASpawn] ScheduleRespawn` → **respawn scheduled**, labelled with the `player:…` handle, text
  `the game's reason: ProcessSpawning` from the line's `reason:` word. All 5 seen were
  `reason:ProcessSpawning scheduleSpawnType:SignalRespawn`.
- `[EASpawn] PerformRespawn` → **respawn done**, labelled with the `player:…` handle, **no text** —
  the line names the player and their `id:…` and a team, but says nothing about anything else,
  so nothing is invented for it. Verbatim (the tag keeps its brackets, because the game's own
  tag text is `[EASpawn] PerformRespawn`):

```
<2026-12-24T19:39:18.445Z> [Notice] <[EASpawn] PerformRespawn> [EASpawn][EASpawn::CRespawnExecutor::PerformRespawn::<lambda_1>::operator ()] player:TroubleshooterNZ id:204755745570 team:255 lastSpawnTeamId:255 [Team_CGP5][EA]
```

### Shapes the census saw and the reader does not claim

- `[EASpawn] SpawnStateTransition` ×16 in 3 files — a spawn's own state machine, four of each hop
  (`prev:Invalid next:Setup` → `Setup next:SpawnVehicle` → `SpawnVehicle next:ReviveInVehicle` →
  `ReviveInVehicle next:Finished`), so four complete machines. They do **not** pair one-to-one with
  the 5 schedules or 4 performances, and their words name no player: no row.
- `[EASpawn] ReviveAllPlayers` ×5 in 4 files — **every one is `Type:OnGameStart` with
  `bStartingNewGame:1`**, so it is a game starting, never a player being revived: no row.
- `<Inventory Token Flow>` ×458 in 9 files — **448 name no Medical compartment** (`Ore_…`, `Food_…`,
  `Fuel_…`, seats, bunks). These 10 do, in 2 files, and the reader already draws them as medical:
  `PersonalStorage_DRAK_Clipper_Medical` ×4, `Bed_Single_Medical_DRAK_Clipper` ×4,
  `Lootable_Container_Small_Medical_Cabinet_01_1015188611524` ×2. They come as pairs: five
  `Requesting access token … on Inventory[<name>]` and five `Relinquishing access token[granted:
  1] … on Entity[<name>] with Inventory[]` — the ship and the player taking an item and putting
  it back, never an injury.

### What these 18 logs do *not* record — the answer the player asked for

The player's ask was kills, deaths, and ship deaths. The census says, exactly:

- **Ship deaths exist.** 16 `<Vehicle Destroyed>` lines in 5 files, and the card has those rows.
- **A player's death has no tag of its own.** Counted over all 18 files, case-insensitive
  against whole words wherever one is possible (`\b…\b`): `Death` **0**, `died` **0**,
  `MobDeath` **0**, `Score` **0**, `PlayerStats` **0**. `Suit_Equipment` **0**. There is no
  "player died" line anywhere. What a death looks like is its *consequence*: the game scheduled
  a respawn and then performed it — 5 `CRespawnScheduler::ScheduleRespawn` lines naming the
  player and a reason, then 4 `CRespawnExecutor::PerformRespawn` naming the same player. That
  is why those rows are named `respawn scheduled` / `respawn done` and never `player died`:
  the game wrote the schedule and the execution, never the event. A player may also have
  logged out, been resurrected by a medbay, or respawned at base with no schedule at all, so
  a respawn row is the game's own record, not a death certificate.
- **Kills are a credit, never a count.** Counted as *occurrences* (`grep -o`), the case-insensitive
  pattern `kill[a-z]*` appears **23** times in all 18 logs: 16 of them are the one real tag
  fragment, `killer '…'`, and there is exactly **one per `<Vehicle Destroyed>` line** — so the
  game names the killer of every ship it destroyed, all 16. The other 7 are noise: five inside
  the asset name `crlf_consumable_painkiller_01`, one inside `Threadkill`, and one inside a
  contract's own name, `CB_MG_L_Eckhart_KillHVT_E`. There is no kill count, no scoreboard, and
  no "player X killed Y" sentence anywhere. The only kill truth available is a per-row fact:
  which ship a destroyed ship was destroyed by. The card names that inside the row — `killer: …` —
  and **counts no kills**.
- **Nothing else is a scoreboard.** `Score` 0. The nearest noise is `Suit` 27,391 lines and
  `Combat` 210 lines, and neither is a score: the `Suit` hits are all asset names that *contain*
  it (`srvl_undersuit_02_01_01`, `rsi_deckcrew_undersuit_…`), and the 210 `Combat` lines are
  SHUD objective text quoting a number of targets, not a tally.

So of the three things the player asked for, one is a row (`ship destroyed`), one is only a
consequence (`respawn scheduled` / `respawn done` for a death), and one is a credit inside a
destruction row rather than a count (`killer: …`). Nothing else was added.

Read as the player asked, across 24 MB of real sessions: **ships destroyed 16, player deaths
never written at all, respawns 5 scheduled and 4 performed, kills nowhere as a count.** That is
the whole answer their logs give, and it is why the new rows are exactly these three.

## What the log does not record

- **Mission damage.** The sample's 448 case-insensitive `damage` hits are VFX noise — every one
  is an error line whose asset name happens to spell `Damage_Hit`. There is no hull or suit
  damage line in this session at all, so a mission's effect on the hull is not something this
  list can name. Damage stays where it is: the two marks on the holograms, read separately.
- **Mission or contract display names beyond the one a notice carries.** Ids are all the rest
  give, so the card counts missions and names only the one the game spoke of.
- **Rewards beyond the reputation a contract notice carries.** The only reward this session names
  is the 50 Rep inside the accepted contract's own notice, so it is drawn as that contract's row —
  a separate reward row is only made when a *non*-contract notice carries an `<EM4>[…]</EM4>`, and
  this sample has none, which is why the card counts 0 rewards for it.
- **Anything a real session adds.** This one flight started one mission (`bbe2641c-…`, 21:38:26),
  accepted one contract, upserted two new objectives and restated seven, made three of them
  active (`da408dca…` ×6, `470137a7…`, `phase_6f2e6df6…`), ended that mission at 21:42:42 with
  the state `MISSION_STATE_COMPLETED`, and moved medical tokens eight times. Every
  other shape in the vocabulary above is here because the *reader* knows it, not because this
  sample proved it — the 18 real logs above fill those gaps, and where they agree with this
  session the sample stays authoritative for its own shape. What neither proves is a shape
  outside their own 18 files: a live session read off the game's own `:2942`, or another
  player's install, is still a player session.

## The row the page draws

`at`, a source (`log` or `stream`), what happened (`FEED_WORDS`'s words, plus the game's own
label when it had one), and the game's words only when the line left any — that is why most rows
have three parts and only the ones the game spoke of have four. Times are UTC ms; a line with no
time carries `0` and is drawn as `no time`, never as an epoch date. The list is capped at
`FEED_CAP = 400` records and merged with the stream's own marks by time, oldest first.
