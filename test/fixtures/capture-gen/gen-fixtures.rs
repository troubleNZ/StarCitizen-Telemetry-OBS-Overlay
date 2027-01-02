// SPDX-FileCopyrightText: Cloud Imperium Games
// SPDX-License-Identifier: LicenseRef-StarCitizen-Developer-Terms

//! Generates the fixture capture files in `test/fixtures/`, using CIG's own mock.
//!
//! A capture file is "a sequence of length-delimited `TelemetryStreamResponse` messages" — the
//! format `sc-telemetry-mock`'s `capture::write_file` writes and `capture::read_file` replays.
//! Nothing here is hand-written protobuf: every frame is a `TelemetryStreamResponse` built from
//! `sc-telemetry-proto`, the same generated bindings the mock server sends, so a fixture is
//! indistinguishable from a recording of a real stream at the `sc-5.0.4` tag.
//!
//! This file lives in the project and is copied into the SDK checkout by `scripts/fixtures-generate.ts`
//! as `crates/sc-telemetry-mock/examples/gen-fixtures.rs`, which is how it gets the SDK's own
//! generated bindings and its own capture codec. Run it through that script, not by hand.
//!
//! The scripted flight mirrors StarScreen's `--demo`: power up, take off, quantum jump, combat with
//! annunciators lit, land, walk out on foot, then a hazardous atmosphere. That is what makes the
//! project verifiable with no game installed (§11).
//!
//! Field values follow the proto's own doc comments, which is where the ranges come from: shield
//! faces and hull are 0.0-1.0 ratios, blood oxygen is 0.0-1.0 (`fields.toml` multiplies it by 100
//! while `health` is already 0..100), boost output and reserves are 0.0-1.0, `faces[]` is Front,
//! Back, Left, Right, and `location.hierarchy[]` runs outermost first.

use std::path::PathBuf;

use sc_telemetry_mock::capture::write_file;
use sc_telemetry_proto::v1::{
    ActorContract,
    ActorEnvironment,
    ActorFrame,
    ActorLocation,
    ActorState,
    ActorVitals,
    Availability,
    AxisFeedback,
    ContractDetails,
    ContractObjective,
    Countermeasures,
    EventsFrame,
    FeedbackAxes,
    ForceFeedbackFrame,
    FrameHeader,
    GameDebugInfo,
    GameEvent,
    GameFrame,
    Gauge,
    LocationName,
    NetworkStats,
    ServerPerformance,
    TelemetryStreamResponse,
    VehicleAnnunciator,
    VehicleDoorState,
    VehicleFlight,
    VehicleFlightInstruments,
    VehicleFlightSettings,
    VehicleFlightState,
    VehicleFrame,
    VehicleMasterModeState,
    VehiclePowerState,
    VehicleQuantumTravel,
    VehicleShields,
    VehicleState,
    VehicleThrusterBoost,
    VideoMemory,
    WeaponsFrame,
    WeaponsSettings,
    WeaponState,
};

/// The clock every fixture shares: one game second per frame, from a fixed epoch. Fixtures are
/// committed, so the epoch is fixed too — a re-run must not change what the tests assert about.
const START_MS: i64 = 1_766_620_800_000;

/// `ActorLocomotionState`.
const ON_FOOT: i32 = 1;
const EVA: i32 = 2;
const SEATED: i32 = 3;

/// `QuantumTravelState`.
const QT_OFF: i32 = 1;
const QT_IDLE: i32 = 2;
const QT_ALIGNING: i32 = 3;
const QT_TRAVELING: i32 = 4;
const QT_COOLDOWN: i32 = 5;

/// `VehicleMasterMode`.
const MODE_NAV: i32 = 1;
const MODE_SCM: i32 = 2;

/// `AnnunciatorState`.
const ANN_NOMINAL: i32 = 1;
const ANN_OFF: i32 = 2;
const ANN_MINOR_FLASHING: i32 = 3;
const ANN_MINOR_ON: i32 = 4;
const ANN_MAJOR_FLASHING: i32 = 5;

/// `GameEventType`.
const EVENT_SPAWN: i32 = 1;
const EVENT_ENTER_SEAT: i32 = 3;
const EVENT_LEAVE_SEAT: i32 = 4;
const EVENT_DEAD: i32 = 2;
const EVENT_DOWNED: i32 = 6;

/// `VehicleComponentDeploymentState`.
const DEPLOYED: i32 = 3;
const RETRACTED: i32 = 1;
const DEPLOYING: i32 = 2;
const RETRACTING: i32 = 4;

/// `DoorOpenState` / `DoorLockState`.
const DOOR_OPENED: i32 = 1;
const DOOR_CLOSED: i32 = 2;
const DOOR_UNLOCKED: i32 = 1;

/// `CountermeasureType`.
const CM_DECOY: i32 = 1;
const CM_NOISE: i32 = 2;

/// `ActorCrewRole`.
const ROLE_PILOT: i32 = 1;

/// `ActorOperatorMode`.
const MODE_FLIGHT: i32 = 2;
const MODE_COMBAT: i32 = 3;

/// `VehicleType`.
const TYPE_SPACESHIP: i32 = 1;

/// `GameState`.
const STATE_IN_GAME: i32 = 3;
const STATE_LOADING: i32 = 2;

/// One frame of the scripted ship flight. `index` is the frame's position in the flight.
fn ship_frame(index: usize) -> TelemetryStreamResponse {
    let sequence = (index + 1) as u64;
    let game_time = START_MS + (index as i64 * 1_000);

    // Phases, in frames: 0-14 powered up and landed, 15-39 taking off, 40-59 quantum travel,
    // 60-79 combat, 80-99 landing.
    let takeoff = index >= 15 && index < 96;
    let aligning = index >= 40 && index < 46;
    let traveling = index >= 46 && index < 58;
    let combat = index >= 60 && index < 80;
    let landed = !takeoff;

    let speed = match index {
        0..15 => 0.0,
        15..40 => ((index - 15) as f32) * 40.0,
        40..60 => 12_000.0 + ((index - 40) as f32) * 250.0,
        60..80 => 240.0 + ((index - 60) as f32) * 3.0,
        _ => 90.0 - ((index - 80) as f32) * 4.5,
    };
    let altitude = if index < 15 {
        None
    } else if index < 40 {
        Some(((index - 15) as f32) * 120.0)
    } else if index < 60 {
        None
    } else {
        let down = 300.0 - ((index - 60) as f32) * 11.0;
        Some(if down < 4.0 { 4.0 } else { down })
    };
    let vertical = if index >= 15 && index < 40 {
        120.0
    } else if index >= 80 && index < 96 {
        -18.0
    } else {
        0.0
    };
    // One full clockwise compass turn over the 100 ship frames: 0 pointing away from the
    // viewer, 90 to the right, 180 toward the viewer, 270 to the left (see projectHull).
    let heading = ((index as f32) * 3.6) % 360.0;

    // `quantum_fuel` is `optional`: the game leaves it unset for a ship with no quantum drive.
    // Here it is absent for the first half of the flight and present after, which is the shape the
    // snapshot layer has to survive (an optional field appearing mid-stream, not a value changing).
    let quantum_fuel = if index < 50 { None } else { Some(0.82 - (index as f32) * 0.001) };

    // Shields: four faces on a quadrant ship, dropping through the combat phase.
    let damage = if combat { ((index - 60) as f32) * 0.02 } else { 0.0 };
    let faces = vec![1.0 - damage, 1.0 - damage * 0.5, 1.0 - damage * 0.25, 1.0 - damage];
    let shield_level = faces.iter().fold(0.0, |total, level| total + level) / faces.len() as f32;

    let power_on = index >= 2;
    let power = VehiclePowerState {
        powerplants: power_on,
        engines: power_on && index >= 6,
        weapons: power_on && combat,
        coolers: power_on,
        life_support: power_on,
        gravity_generators: power_on && index >= 20,
        sensors: index >= 30,
        shield_generators: power_on,
        shield_emitters: power_on,
    };

    let master_mode = if combat { MODE_SCM } else { MODE_NAV };
    let spooled = !(index >= 60 && index < 63);

    let quantum_travel = VehicleQuantumTravel {
        state: match index {
            0..40 => QT_OFF,
            40..46 => QT_ALIGNING,
            46..58 => QT_TRAVELING,
            58..60 => QT_COOLDOWN,
            _ => QT_IDLE,
        },
        spool_ratio: if aligning { ((index - 40) as f32) * 0.16 } else { 1.0 },
        calibration_ratio: if aligning { ((index - 40) as f32) * 0.2 } else { 1.0 },
        destination: if index >= 40 && index < 58 {
            Some(LocationName {
                id: "Orison".to_owned(),
                display_name: "Orison".to_owned(),
            })
        } else {
            None
        },
        eta_seconds: if index >= 46 && index < 58 { Some((58 - index) as f32) } else { None },
        remaining_distance_m: if index >= 46 && index < 58 { Some(((58 - index) as f64) * 4_000_000.0) } else { None },
    };

    // Landing gear walks through every deployment state, which is what the `GEAR` panel shows:
    // deployed on the pad, retracting after takeoff, retracted in flight, deploying to land.
    let gear = if index < 15 {
        Some(DEPLOYED)
    } else if index < 18 {
        Some(RETRACTING)
    } else if index < 84 {
        Some(RETRACTED)
    } else if index < 87 {
        Some(DEPLOYING)
    } else {
        Some(DEPLOYED)
    };

    TelemetryStreamResponse {
        header: Some(FrameHeader {
            sequence,
            game_time_unix_ms: game_time,
        }),
        vehicle: Some(VehicleFrame {
            state: Some(VehicleState {
                name: "Drake Clipper".to_owned(),
                class_name: "DRAK_CLIPPER".to_owned(),
                manufacturer: "Drake Interplanetary".to_owned(),
                r#type: TYPE_SPACESHIP,
                lights_enabled: index >= 10,
                doors: Some(VehicleDoorState {
                    open_state: if index >= 90 { DOOR_OPENED } else { DOOR_CLOSED },
                    lock_state: DOOR_UNLOCKED,
                }),
                annunciators: Some(VehicleAnnunciator {
                    pwr: if power_on { ANN_NOMINAL } else { ANN_OFF },
                    wpn: if combat { ANN_MINOR_FLASHING } else { ANN_NOMINAL },
                    thr: ANN_NOMINAL,
                    shld: if combat && index >= 66 { ANN_MAJOR_FLASHING } else { ANN_NOMINAL },
                    cool: if combat && index >= 70 { ANN_MINOR_ON } else { ANN_NOMINAL },
                    qdrv: if traveling { ANN_NOMINAL } else { ANN_OFF },
                    radr: if index >= 30 { ANN_NOMINAL } else { ANN_OFF },
                    prox: if landed { ANN_MINOR_FLASHING } else { ANN_NOMINAL },
                    hit: if combat && index >= 64 { ANN_MAJOR_FLASHING } else { ANN_NOMINAL },
                    misl: ANN_NOMINAL,
                }),
                flight: Some(VehicleFlight {
                    state: Some(VehicleFlightState {
                        is_landed: landed,
                        gear,
                        // The scripted flight leaves VTOL unset, so the `VTOL` panel reads as
                        // no data rather than as "retracted".
                        vtol: None,
                        transformation: Some(RETRACTED),
                    }),
                    settings: Some(VehicleFlightSettings {
                        // `Availability` is a tri-state: absent is "the ship has no such system",
                        // `enabled = false` is "installed but cannot be toggled", and the pair
                        // `enabled && !active` is "installed, off". A hauler has no wind
                        // compensation and no command behaviour, so those two stay absent.
                        ifcs_coupled: Some(availability(true, index >= 6)),
                        ifcs_esp: Some(availability(true, combat)),
                        ifcs_gravity_compensation: Some(availability(true, index >= 20)),
                        ifcs_g_safe: Some(availability(true, true)),
                        ifcs_cruise_mode: Some(availability(true, index >= 30 && !combat)),
                        ifcs_speed_limiter: Some(availability(true, false)),
                        ifcs_proximity_assist: Some(availability(true, true)),
                        ifcs_proximity_assist_landing: Some(availability(true, index >= 84)),
                        ifcs_stability: Some(availability(true, true)),
                        ifcs_core: Some(availability(true, true)),
                        ifcs_wind_compensation: None,
                        ifcs_command_behaviour: None,
                        ifcs_spacebreak_enables_boost: true,
                        ifcs_g_safe_disabled_by_boost: index >= 20 && index < 40,
                        advanced_hud_enabled_scm: combat,
                        advanced_hud_enabled_nav: !combat,
                        advanced_hud_labels: index >= 60,
                        course_prediction: true,
                        flight_light_amplification: index >= 92,
                    }),
                    instruments: Some(VehicleFlightInstruments {
                        speed,
                        hydrogen_fuel: 0.64 - (index as f32) * 0.002,
                        quantum_fuel,
                        g_meter: Some(Gauge { current: 1.0 + (index as f32) * 0.02, max: 6.0 }),
                        boost: Some(VehicleThrusterBoost {
                            engaged: index >= 20 && index < 40,
                            output: if index >= 20 && index < 40 { 1.0 } else { 0.0 },
                            reserves: 1.0 - (index as f32) * 0.009,
                            critical: index >= 95,
                        }),
                        altitude,
                        radar_altitude: altitude.unwrap_or(1_200_000.0),
                        vertical_speed_indicator: vertical,
                        atmospheric_density: if index >= 40 && index < 60 { 0.0 } else { 1.0 },
                        heading,
                    }),
                }),
                power: Some(power),
                shields: Some(VehicleShields {
                    level: shield_level,
                    faces,
                }),
                health: Some(1.0 - damage * 0.5),
                master_mode: Some(VehicleMasterModeState {
                    mode: master_mode,
                    spooled,
                }),
                quantum_travel: Some(quantum_travel),
            }),
        }),
        weapons: Some(WeaponsFrame {
            settings: Some(WeaponsSettings {
                fallback_convergence_distance: true,
                magnified_ui: false,
                precision_lines: index >= 60,
                staggered_fire: index >= 70,
                use_lag_pips: true,
                use_single_pips: false,
                use_fading_pips: combat,
                // Gimbals locked is inverted in the catalogue: the key shows gimbals free.
                gimbals_locked: !combat,
            }),
            preset_index: if combat { 1 } else { 0 },
            preset_name: (if combat { "Fighter preset" } else { "All Weapons" }).to_owned(),
            weapons: vec![
                WeaponState {
                    name: "GA-TM4 Cyclone Missile Rack".to_owned(),
                    is_powered: combat,
                    ready_to_fire: combat,
                    contained_in_preset: true,
                },
                WeaponState {
                    name: "GA-SC2 Hornet Laser Cannon".to_owned(),
                    is_powered: combat && index >= 62,
                    ready_to_fire: combat && index >= 62,
                    contained_in_preset: true,
                },
                WeaponState {
                    name: "PAX-T4 Missile Rack".to_owned(),
                    is_powered: false,
                    ready_to_fire: false,
                    contained_in_preset: false,
                },
            ],
            countermeasures: vec![
                Countermeasures {
                    r#type: CM_DECOY,
                    amount: if combat { 24 - ((index - 60) as u32) } else { 24 },
                },
                Countermeasures {
                    r#type: CM_NOISE,
                    amount: if combat { 12 - ((index - 60) as u32) / 2 } else { 12 },
                },
            ],
        }),
        events: Some(EventsFrame {
            events: if index == 0 {
                vec![GameEvent { r#type: EVENT_ENTER_SEAT }]
            } else if index == 66 {
                vec![GameEvent { r#type: EVENT_DEAD }]
            } else if index == 70 {
                vec![GameEvent { r#type: EVENT_SPAWN }]
            } else {
                vec![]
            },
        }),
        actor: Some(ActorFrame {
            vitals: Some(ActorVitals {
                health: Some(Gauge { current: 100.0, max: 100.0 }),
                // Blood oxygen is a 0.0-1.0 saturation level; `fields.toml` multiplies it by 100.
                oxygen: Some(Gauge { current: 0.98 - (index as f32) * 0.0005, max: 1.0 }),
                hunger: Some(Gauge { current: 71.5 - (index as f32) * 0.05, max: 100.0 }),
                thirst: Some(Gauge { current: 63.0 - (index as f32) * 0.04, max: 100.0 }),
                body_temperature: Some(Gauge { current: 36.6, max: 37.0 }),
                heart_rate: 68.0 + (index as f32) * 0.1,
                gravity: if traveling { 3.0 } else { 1.0 },
                pressure: 1.0,
                intoxication_level: 0,
            }),
            state: Some(ActorState {
                locomotion: SEATED,
                crew_role: ROLE_PILOT,
                seat_name: "Pilot".to_owned(),
                uec_balance: 120_000 - (index as i64) * 25,
                operator_mode: Some(if combat { MODE_COMBAT } else { MODE_FLIGHT }),
                location: Some(ActorLocation {
                    hierarchy: vec![
                        LocationName { id: "a79_01_01".to_owned(), display_name: "Crusader".to_owned() },
                        LocationName { id: "Orison".to_owned(), display_name: "Orison".to_owned() },
                    ],
                    jurisdiction: Some(LocationName {
                        id: "UEE".to_owned(),
                        display_name: "United Empire of Earth".to_owned(),
                    }),
                    armistice_zone: combat,
                }),
                tracked_contract: contract(index),
                crime_stat: if combat { 6 } else { 0 },
                player_name: "Tristan".to_owned(),
            }),
            environment: Some(ActorEnvironment {
                external_temperature: -4.0,
                ambient_radiation_rate: 0.0,
                breathable_atmosphere: true,
            }),
        }),
        force_feedback: Some(ForceFeedbackFrame {
            angular: Some(FeedbackAxes {
                x: Some(AxisFeedback { resistance: if takeoff { 0.4 } else { 0.0 }, damping: 0.1 }),
                y: Some(AxisFeedback { resistance: 0.0, damping: 0.2 }),
                z: Some(AxisFeedback { resistance: 0.0, damping: 0.2 }),
            }),
            linear: Some(FeedbackAxes {
                x: Some(AxisFeedback { resistance: 0.0, damping: 0.1 }),
                y: Some(AxisFeedback { resistance: speed / 24_000.0, damping: 0.0 }),
                z: Some(AxisFeedback { resistance: 0.0, damping: 0.1 }),
            }),
            gunfire: if combat { 0.6 } else { 0.0 },
            stick_shaker: if index >= 15 && index < 40 { 0.2 } else { 0.0 },
        }),
        // No turret sub-frame: the scripted capture leaves turret absent, so `light_amp` falls
        // back to the canopy setting, which is what `FirstPresent` is for.
        turret: None,
        game: Some(GameFrame {
            state: STATE_IN_GAME,
            menu_open: false,
            game_mode: "SC_Default".to_owned(),
            debug: debug_info(index),
        }),
    }
}

/// One frame of the on-foot leg: the player has left the ship and is walking a hazardous world.
fn foot_frame(index: usize, sequence: u64) -> TelemetryStreamResponse {
    let game_time = START_MS + (100_000 + index as i64 * 1_000);
    let hazardous = index >= 30;

    TelemetryStreamResponse {
        header: Some(FrameHeader {
            sequence,
            game_time_unix_ms: game_time,
        }),
        // No `vehicle` and no `weapons`: the game stops sending them once the player is on foot,
        // which is what makes the wall swap its ship panels for the vitals ones.
        vehicle: None,
        weapons: None,
        events: Some(EventsFrame {
            events: if index == 0 {
                vec![GameEvent { r#type: EVENT_LEAVE_SEAT }]
            } else if index == 45 {
                vec![GameEvent { r#type: EVENT_DOWNED }]
            } else {
                vec![]
            },
        }),
        actor: Some(ActorFrame {
            vitals: Some(ActorVitals {
                health: Some(Gauge {
                    current: if hazardous { 82.0 - (index as f32) * 0.6 } else { 100.0 },
                    max: 100.0,
                }),
                oxygen: Some(Gauge {
                    current: if hazardous { 0.6 - (index as f32) * 0.009 } else { 0.99 },
                    max: 1.0,
                }),
                hunger: Some(Gauge { current: 66.5, max: 100.0 }),
                thirst: Some(Gauge { current: 58.0, max: 100.0 }),
                body_temperature: Some(Gauge {
                    current: if hazardous { 41.5 } else { 36.9 },
                    max: 37.0,
                }),
                heart_rate: 72.0 + (index as f32) * 0.4,
                gravity: 1.0,
                pressure: 0.9,
                intoxication_level: if index >= 20 { 1 } else { 0 },
            }),
            state: Some(ActorState {
                locomotion: if index < 12 { EVA } else { ON_FOOT },
                // Crew role and seat are only set while seated, so they clear here and read as
                // `---`, not as the seat the player just left.
                crew_role: 0,
                seat_name: "".to_owned(),
                uec_balance: 119_000,
                operator_mode: None,
                location: Some(ActorLocation {
                    hierarchy: vec![
                        LocationName { id: "a79_01_01".to_owned(), display_name: "Crusader".to_owned() },
                        LocationName { id: "a79_01_01_02".to_owned(), display_name: "Dayton".to_owned() },
                        LocationName {
                            id: "Dayton_Outpost_01a".to_owned(),
                            display_name: "Dayton Outpost 01a".to_owned(),
                        },
                    ],
                    jurisdiction: Some(LocationName {
                        id: "UEE".to_owned(),
                        display_name: "United Empire of Earth".to_owned(),
                    }),
                    armistice_zone: false,
                }),
                tracked_contract: None,
                crime_stat: 0,
                player_name: "Tristan".to_owned(),
            }),
            environment: Some(ActorEnvironment {
                external_temperature: if hazardous { 61.0 } else { 22.0 },
                ambient_radiation_rate: if hazardous { 0.62 } else { 0.04 },
                breathable_atmosphere: !hazardous,
            }),
        }),
        force_feedback: None,
        turret: None,
        game: Some(GameFrame {
            state: STATE_IN_GAME,
            menu_open: false,
            game_mode: "SC_Default".to_owned(),
            debug: Some(GameDebugInfo {
                fps: 61.0,
                frame_time_ms: 16.4,
                main_thread_ms: 9.1,
                render_thread_ms: 12.7,
                gpu_ms: Some(14.0),
                vram: Some(VideoMemory { used_mb: 5_120, budget_mb: 16_384 }),
                network: Some(NetworkStats { ping_ms: 41.0, packet_loss_percent: 0.2, bits_per_second_in: 180_000, bits_per_second_out: 96_000 }),
                server: Some(ServerPerformance { fps: 30.0, min_frame_time_ms: 22.0, max_frame_time_ms: 61.0, hitch_count: 3 }),
                universe_time_unix_ms: game_time + 40_000,
                shard_id: Some("5c8a".to_owned()),
                shard_name: Some("5-52-B800".to_owned()),
            }),
        }),
    }
}

/// A frame with no `actor` and no `vehicle`: the game sends these while a menu is open, and the
/// wall must read that as "menus", not "the connection died" (§3.2).
fn menu_frame(sequence: u64) -> TelemetryStreamResponse {
    TelemetryStreamResponse {
        header: Some(FrameHeader {
            sequence,
            game_time_unix_ms: START_MS + 200_000,
        }),
        vehicle: None,
        weapons: None,
        events: Some(EventsFrame { events: vec![] }),
        actor: None,
        force_feedback: None,
        turret: None,
        game: Some(GameFrame {
            state: STATE_LOADING,
            menu_open: true,
            game_mode: "SC_Default".to_owned(),
            debug: Some(GameDebugInfo {
                fps: 60.0,
                frame_time_ms: 16.7,
                main_thread_ms: 4.0,
                render_thread_ms: 6.0,
                gpu_ms: Some(9.0),
                vram: Some(VideoMemory { used_mb: 2_048, budget_mb: 16_384 }),
                universe_time_unix_ms: START_MS + 200_000,
                ..GameDebugInfo::default()
            }),
        }),
    }
}

/// `Availability` as the catalogue reads it: absent is not installed, `enabled` is installable,
/// `active` is running.
fn availability(installed: bool, active: bool) -> Availability {
    Availability { enabled: installed, active }
}

/// The tracked contract, sent once per revision: details are present in the first frames of
/// revision 3 and of revision 4, then absent, which is the shape §4.1's stickiness exists for.
fn contract(index: usize) -> Option<ActorContract> {
    if index < 3 {
        return Some(ActorContract {
            revision: 3,
            details: Some(ContractDetails {
                contract_id: "c4771".to_owned(),
                title: "Delivery: Crusader to Orison".to_owned(),
                giver_name: "Landsdown Freight Co".to_owned(),
                current_objective: Some(ContractObjective {
                    text: "Deliver 3/5 boxes to Orison".to_owned(),
                }),
                objectives_completed: 2,
                objectives_total: 5,
                ends_at_unix_ms: Some(START_MS + 3_600_000),
            }),
        })
    }
    if index == 40 {
        return Some(ActorContract {
            revision: 4,
            details: Some(ContractDetails {
                contract_id: "c4771".to_owned(),
                title: "Delivery: Crusader to Orison".to_owned(),
                giver_name: "Landsdown Freight Co".to_owned(),
                current_objective: Some(ContractObjective {
                    text: "Deliver the last box to Orison".to_owned(),
                }),
                objectives_completed: 4,
                objectives_total: 5,
                ..ContractDetails::default()
            }),
        })
    }
    Some(ActorContract { revision: if index >= 40 { 4 } else { 3 }, ..ActorContract::default() })
}

/// `GameDebugInfo` is present only while the in-game overlay is on, and its own sub-messages are
/// absent until the renderer or the server has something to report — so the perf panels read as
/// no data early in the flight, not as zero.
fn debug_info(index: usize) -> Option<GameDebugInfo> {
    if index < 10 {
        return None
    }
    Some(GameDebugInfo {
        fps: 58.0 - (index as f32) * 0.05,
        frame_time_ms: 17.2,
        main_thread_ms: 9.4,
        render_thread_ms: 13.1,
        gpu_ms: if index < 30 { None } else { Some(15.8) },
        vram: if index < 20 { None } else { Some(VideoMemory { used_mb: 5_888, budget_mb: 16_384 }) },
        network: if index < 8 { None } else { Some(NetworkStats { ping_ms: 38.0, packet_loss_percent: 0.1, bits_per_second_in: 210_000, bits_per_second_out: 120_000 }) },
        server: if index < 20 { None } else { Some(ServerPerformance { fps: 29.5, min_frame_time_ms: 24.0, max_frame_time_ms: 71.0, hitch_count: 7 }) },
        universe_time_unix_ms: START_MS + 40_000,
        shard_id: if index < 20 { None } else { Some("5c8a".to_owned()) },
        shard_name: if index < 20 { None } else { Some("5-52-B800".to_owned()) },
    })
}

/// The whole demo: the ship flight, then the on-foot leg, with sequence numbers continuing across
/// the two, which is what the game does.
fn demo() -> Vec<TelemetryStreamResponse> {
    let mut frames: Vec<TelemetryStreamResponse> = (0..100).map(|index| ship_frame(index)).collect();
    frames.extend((0..60).map(|index| foot_frame(index, (101 + index) as u64)));
    frames
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let dir = PathBuf::from(
        std::env::args().nth(1).unwrap_or("test/fixtures".to_owned()),
    );

    let fixtures = [
        ("ship.capture", (0..100).map(|index| ship_frame(index)).collect()),
        ("foot.capture", (0..60).map(|index| foot_frame(index, (index + 1) as u64)).collect()),
        ("menu.capture", (1..21).map(menu_frame).collect()),
        ("demo.capture", demo()),
    ];

    for (name, frames) in fixtures {
        let path = dir.join(name);
        write_file(&path, &frames).expect("writing the fixture");
        println!("{} frames -> {}", frames.len(), path.display());
    }

    Ok(())
}
