use serde::{Deserialize, Serialize};

/// Current room-settings schema version. Bumped when the shape of the known
/// settings fields changes in a way clients need to reason about.
pub const ROOM_SETTINGS_VERSION: u32 = 1;

/// Versioned, forward-compatible room settings.
///
/// Only the host may mutate these. The struct carries an explicit `version`
/// plus a flattened bag (`fields`) so future additions (physics mode, theme,
/// delegated roller, ...) slot in without a protocol break: unknown/newer
/// fields round-trip through `fields` and are ignored by older clients rather
/// than causing a deserialization failure.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RoomSettings {
    pub version: u32,
    #[serde(flatten, default)]
    pub fields: serde_json::Map<String, serde_json::Value>,
}

impl Default for RoomSettings {
    fn default() -> Self {
        Self {
            version: ROOM_SETTINGS_VERSION,
            fields: serde_json::Map::new(),
        }
    }
}

/// Messages sent from client to server
#[derive(Debug, Deserialize)]
#[serde(tag = "type")]
#[serde(rename_all = "snake_case")]
pub enum ClientMessage {
    Join {
        #[serde(rename = "roomId")]
        _room_id: String,
        #[serde(rename = "displayName")]
        display_name: String,
        color: String,
        /// Stable, client-supplied token used to reclaim a held seat after a
        /// dropped connection (graceful rejoin). Absent for brand-new clients.
        #[serde(rename = "reconnectToken", default)]
        reconnect_token: Option<String>,
        /// Optional Supabase access token (JWT). Auth is optional: guest players
        /// omit it (silent guest). A valid token binds the seat to the player's
        /// Supabase user id; an invalid/expired token is rejected (ADR 006).
        #[serde(rename = "authToken", default)]
        auth_token: Option<String>,
    },
    SpawnDice {
        dice: Vec<SpawnDiceEntry>,
    },
    RemoveDice {
        #[serde(rename = "diceIds")]
        dice_ids: Vec<String>,
    },
    /// Roll every die this seat owns.
    ///
    /// `savedRollName` is optional **client-provided display metadata** naming
    /// the saved roll the command came from (issue #244). It carries the same
    /// trust model as Shared-ADR-005 `presentation`: the room never interprets
    /// it, never lets it change physics or scoring, and only keeps it so
    /// out-of-band display surfaces (the Discord room advert) can say *what*
    /// was rolled. Truncated on ingestion by
    /// [`crate::room::sanitize_saved_roll_name`].
    ///
    /// The field is optional for back-compat: clients predating #244 send a
    /// bare `{"type":"roll"}`, which must keep deserializing (a released client
    /// and a newer server coexist on every deploy). See
    /// `test_deserialize_roll_without_saved_roll_name`.
    Roll {
        #[serde(rename = "savedRollName", default)]
        saved_roll_name: Option<String>,
    },
    UpdateColor {
        color: String,
    },
    Leave,
    /// Host-only removal of another player from the room. This frees the
    /// target's held seat, reconnect credential, and dice immediately.
    RemovePlayer {
        #[serde(rename = "playerId")]
        player_id: String,
    },
    DragStart {
        #[serde(rename = "dieId")]
        die_id: String,
        #[serde(rename = "grabOffset")]
        grab_offset: [f32; 3],
        #[serde(rename = "worldPosition")]
        world_position: [f32; 3],
    },
    DragMove {
        #[serde(rename = "dieId")]
        die_id: String,
        #[serde(rename = "worldPosition")]
        world_position: [f32; 3],
    },
    DragEnd {
        #[serde(rename = "dieId")]
        die_id: String,
        #[serde(rename = "velocityHistory")]
        velocity_history: Vec<VelocityHistoryEntry>,
    },
    UpdateSettings {
        settings: RoomSettings,
    },
    /// Continuous device-motion field (Shared-ADR-010): `field` is a world-space
    /// acceleration (U/s²) — the non-inertial pseudo-force of the sender's dice box
    /// — applied every physics tick to the dice the sender may affect under the
    /// room's `motionControl` policy (`Room::can_apply_motion`). Latched with a
    /// staleness timeout and magnitude-clamped server-side. Sent continuously while
    /// motion is engaged; a single zero field stops it.
    MotionField {
        field: [f32; 3],
        /// Optional so legacy clients that send only `field` remain valid.
        #[serde(default, rename = "angularAccel")]
        angular_accel: [f32; 3],
    },
    /// Host-only: resize the shared arena to the given aspect ratio (width/height).
    /// The server derives the bounds and broadcasts the new `EngineConfig`
    /// (Shared-ADR-009).
    SetArena {
        aspect: f32,
        /// Floor area in square world units. Absent from clients that predate table
        /// sizes, which get the standard area.
        #[serde(default)]
        area: Option<f32>,
    },
}

#[derive(Debug, Deserialize)]
pub struct SpawnDiceEntry {
    pub id: String,
    #[serde(rename = "diceType")]
    pub dice_type: DiceType,
    pub presentation: Option<DicePresentationMetadata>,
    /// Optional explicit spawn position `[x, y, z]`. When present the die is
    /// placed here (clamped into the arena) instead of the deterministic
    /// drop grid — used to carry a solo room's dice into a fresh server room
    /// at their exact resting spots. Absent for normal drop-in spawns.
    #[serde(default)]
    pub position: Option<[f32; 3]>,
    /// Optional explicit spawn orientation (quaternion `[x, y, z, w]`). Paired
    /// with `position` to reproduce a carried die's resting face; the settle
    /// detector then reports the same value. Absent for normal spawns.
    #[serde(default)]
    pub rotation: Option<[f32; 4]>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DicePresentationMetadata {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inventory_die_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub set_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rarity: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accent_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub material: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_asset_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_asset_version_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_asset_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unsupported_reason: Option<String>,
    /// Percentile (d100) pairing. Both halves of one d100 carry the SAME
    /// `percentilePairId` with opposite `percentileRole`s (`"tens"` / `"ones"`).
    ///
    /// The room NEVER interprets these — like the rest of `presentation` they are
    /// opaque client display metadata that the server merely echoes back on
    /// `dice_spawned` and `roll_complete` (Shared-ADR-005). Carrying the pairing
    /// on the dice is what lets remote players and reconnecting clients rebuild
    /// the pair; see `src/lib/percentileRolls.ts`.
    ///
    /// INVARIANT: mirrored on `DicePresentationMetadata` in
    /// `src/lib/multiplayerMessages.ts` (Shared-ADR-002 manual sync).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percentile_pair_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percentile_role: Option<String>,
    /// Marks one of the infinite fallback "basic" dice — a plain white body with
    /// black numerals that every player has an unlimited supply of and that
    /// never appears in any inventory.
    ///
    /// Like the rest of `presentation` the room NEVER interprets this; it is
    /// opaque client display metadata echoed back on `dice_spawned` and
    /// `roll_complete` (Shared-ADR-005), which is what lets other players and
    /// reconnecting clients render a basic die as a basic die instead of falling
    /// back to the owner's player colour.
    ///
    /// INVARIANT: mirrored on `DicePresentationMetadata` in
    /// `src/lib/multiplayerMessages.ts` (Shared-ADR-002 manual sync).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub basic: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct VelocityHistoryEntry {
    pub position: [f32; 3],
    pub time: f32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DiceType {
    D4,
    D6,
    D8,
    D10,
    /// Percentile **tens** die: the d10 pentagonal trapezohedron (same geometry,
    /// collider and settle contract as [`DiceType::D10`]) whose faces read
    /// `00, 10, … 90` instead of `0..=9`. A d100 roll is one `D10Tens` + one
    /// `D10`; the combined result is `tens + ones`, with `00 + 0` reading 100
    /// on the client (see `src/lib/percentileRolls.ts`). The room total is a
    /// plain face-value sum, so `00 + 0` totals 0 server-side — a display-only
    /// divergence, deliberately kept so the server stays a dumb sum.
    #[serde(rename = "d10tens")]
    D10Tens,
    D12,
    D20,
}

impl DiceType {
    /// The natural minimum and maximum face this die can land, for surfaces that
    /// want to call out a crit. `None` where "natural extreme" carries no
    /// meaning: [`DiceType::D10Tens`] is half of a percentile pair, and its `00`
    /// reads as 100 rather than 0 when the ones die shows `0`, so neither of its
    /// extremes is unambiguously a high or low roll.
    #[must_use]
    pub const fn natural_faces(self) -> Option<(u32, u32)> {
        match self {
            Self::D4 => Some((1, 4)),
            Self::D6 => Some((1, 6)),
            Self::D8 => Some((1, 8)),
            // Engine faces read 0..=9; the 1–10 "virtual d10" is a client mapping.
            Self::D10 => Some((0, 9)),
            Self::D10Tens => None,
            Self::D12 => Some((1, 12)),
            Self::D20 => Some((1, 20)),
        }
    }
}

/// Messages sent from server to client
#[derive(Debug, Serialize, Clone)]
#[serde(tag = "type")]
#[serde(rename_all = "snake_case")]
pub enum ServerMessage {
    RoomState {
        #[serde(rename = "roomId")]
        room_id: String,
        #[serde(rename = "hostId")]
        host_id: Option<String>,
        /// The recipient's own player id. Lets the client set `localPlayerId`
        /// deterministically (needed for graceful rejoin, where the reclaimed
        /// player is not necessarily last in the unordered players list).
        #[serde(rename = "localPlayerId", skip_serializing_if = "Option::is_none")]
        local_player_id: Option<String>,
        players: Vec<PlayerInfo>,
        dice: Vec<DiceState>,
        settings: RoomSettings,
        /// Engine physics constants the client needs at runtime (arena bounds,
        /// motion clamp/rate-limit). Built from the single source of truth in
        /// `crate::physics`; the client reads these instead of a copied literal
        /// (epic #111, Shared-ADR-007).
        config: crate::config::EngineConfig,
    },
    HostChanged {
        #[serde(rename = "hostId")]
        host_id: String,
    },
    SettingsUpdated {
        settings: RoomSettings,
    },
    /// The host resized the shared arena (Shared-ADR-009). Carries the room's new
    /// `EngineConfig` (arena bounds) so every client reflows walls, shadows, and
    /// camera. Broadcast to all players; unlike `room_state.config` this is not
    /// join-only, closing the mid-session config-delivery gap.
    ArenaChanged {
        config: crate::config::EngineConfig,
    },
    PlayerJoined {
        player: PlayerInfo,
    },
    PlayerLeft {
        #[serde(rename = "playerId")]
        player_id: String,
    },
    PlayerPresenceChanged {
        #[serde(rename = "playerId")]
        player_id: String,
        connected: bool,
    },
    RemovedFromRoom {
        reason: String,
    },
    DiceSpawned {
        #[serde(rename = "ownerId")]
        owner_id: String,
        dice: Vec<DiceState>,
    },
    DiceRemoved {
        #[serde(rename = "diceIds")]
        dice_ids: Vec<String>,
    },
    RollStarted {
        #[serde(rename = "playerId")]
        player_id: String,
        #[serde(rename = "diceIds")]
        dice_ids: Vec<String>,
    },
    PhysicsSnapshot {
        tick: u64,
        dice: Vec<DiceSnapshot>,
    },
    DieSettled {
        #[serde(rename = "diceId")]
        dice_id: String,
        #[serde(rename = "faceValue")]
        face_value: u32,
        position: [f32; 3],
        rotation: [f32; 4],
    },
    /// A previously-settled die was bumped back into motion by a collision.
    /// Purely a client feedback signal (haptics/SFX); the authoritative re-settled
    /// face still arrives later via `DieSettled`.
    DiceKnocked {
        #[serde(rename = "diceId")]
        dice_id: String,
        position: [f32; 3],
        #[serde(rename = "impactSpeed")]
        impact_speed: f32,
    },
    RollComplete {
        #[serde(rename = "playerId")]
        player_id: String,
        results: Vec<DieResult>,
        total: u32,
    },
    Error {
        code: String,
        message: String,
    },
}

#[derive(Debug, Serialize, Clone)]
pub struct PlayerInfo {
    pub id: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
    pub color: String,
    pub connected: bool,
}

#[derive(Debug, Serialize, Clone)]
pub struct DiceState {
    pub id: String,
    #[serde(rename = "ownerId")]
    pub owner_id: String,
    #[serde(rename = "diceType")]
    pub dice_type: DiceType,
    pub position: [f32; 3],
    pub rotation: [f32; 4],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub presentation: Option<DicePresentationMetadata>,
}

#[derive(Debug, Serialize, Clone)]
pub struct DiceSnapshot {
    pub id: String,
    #[serde(rename = "p")]
    pub position: [f32; 3],
    #[serde(rename = "r")]
    pub rotation: [f32; 4],
}

#[derive(Debug, Serialize, Clone)]
pub struct DieResult {
    #[serde(rename = "diceId")]
    pub dice_id: String,
    #[serde(rename = "diceType")]
    pub dice_type: DiceType,
    #[serde(rename = "faceValue")]
    pub face_value: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub presentation: Option<DicePresentationMetadata>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_deserialize_join_message() {
        let json = r##"{"type":"join","roomId":"abc123","displayName":"Gandalf","color":"#8B5CF6"}"##;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        match msg {
            #[allow(clippy::used_underscore_binding)]
            ClientMessage::Join { _room_id, display_name, color, reconnect_token, auth_token } => {
                assert_eq!(_room_id, "abc123");
                assert_eq!(display_name, "Gandalf");
                assert_eq!(color, "#8B5CF6");
                assert_eq!(reconnect_token, None);
                assert_eq!(auth_token, None);
            }
            _ => panic!("Expected Join message"),
        }
    }

    #[test]
    fn test_deserialize_join_with_reconnect_token() {
        let json = r##"{"type":"join","roomId":"abc123","displayName":"Gandalf","color":"#8B5CF6","reconnectToken":"tok-xyz"}"##;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        match msg {
            ClientMessage::Join { reconnect_token, .. } => {
                assert_eq!(reconnect_token.as_deref(), Some("tok-xyz"));
            }
            _ => panic!("Expected Join message"),
        }
    }

    #[test]
    fn test_deserialize_join_with_auth_token() {
        let json = r##"{"type":"join","roomId":"abc123","displayName":"Gandalf","color":"#8B5CF6","authToken":"jwt.abc.def"}"##;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        match msg {
            ClientMessage::Join { auth_token, reconnect_token, .. } => {
                assert_eq!(auth_token.as_deref(), Some("jwt.abc.def"));
                assert_eq!(reconnect_token, None, "auth and reconnect tokens are independent");
            }
            _ => panic!("Expected Join message"),
        }
    }

    #[test]
    fn test_deserialize_spawn_dice() {
        let json = r#"{"type":"spawn_dice","dice":[{"id":"d1","diceType":"d20"},{"id":"d2","diceType":"d6"}]}"#;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        match msg {
            ClientMessage::SpawnDice { dice } => {
                assert_eq!(dice.len(), 2);
                assert_eq!(dice[0].dice_type, DiceType::D20);
                assert_eq!(dice[1].dice_type, DiceType::D6);
                assert!(dice[0].presentation.is_none());
            }
            _ => panic!("Expected SpawnDice message"),
        }
    }

    #[test]
    fn test_deserialize_spawn_dice_with_presentation_metadata() {
        let json = r##"{"type":"spawn_dice","dice":[{"id":"d1","diceType":"d20","presentation":{"inventoryDieId":"die_lucky_d20","displayName":"Lucky D20","setId":"starter","rarity":"rare","baseColor":"#8b5cf6","customAssetId":"die_lucky_d20","customAssetVersionId":"die_lucky_d20@1/asset@2","customAssetName":"Lucky Mesh","unsupportedReason":"generic fallback"}}]}"##;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        match msg {
            ClientMessage::SpawnDice { dice } => {
                let presentation = dice[0].presentation.as_ref().unwrap();
                assert_eq!(presentation.inventory_die_id.as_deref(), Some("die_lucky_d20"));
                assert_eq!(presentation.display_name.as_deref(), Some("Lucky D20"));
                assert_eq!(presentation.base_color.as_deref(), Some("#8b5cf6"));
                assert_eq!(
                    presentation.custom_asset_version_id.as_deref(),
                    Some("die_lucky_d20@1/asset@2")
                );
                assert_eq!(presentation.unsupported_reason.as_deref(), Some("generic fallback"));
                assert_eq!(presentation.basic, None, "an owned die is never basic");
            }
            _ => panic!("Expected SpawnDice message"),
        }
    }

    /// A basic die (`src/lib/basicDice.ts`) is the infinite fallback the client
    /// spawns whenever a roll wants more dice than the player owns. The room
    /// must carry its marker through untouched — including OMITTING the field
    /// again on the way out for every other die, so an ordinary die can never
    /// arrive at another client looking basic.
    #[test]
    fn test_basic_die_presentation_round_trips() {
        let json = r##"{"type":"spawn_dice","dice":[{"id":"d1","diceType":"d20","presentation":{"basic":true,"displayName":"Basic D20","baseColor":"#ffffff","accentColor":"#000000","material":"plastic"}}]}"##;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        let presentation = match msg {
            ClientMessage::SpawnDice { dice } => dice[0].presentation.clone().unwrap(),
            _ => panic!("Expected SpawnDice message"),
        };

        assert_eq!(presentation.basic, Some(true));
        assert_eq!(presentation.display_name.as_deref(), Some("Basic D20"));
        assert_eq!(presentation.base_color.as_deref(), Some("#ffffff"));
        assert_eq!(presentation.inventory_die_id, None, "basics own no inventory row");

        let echoed = serde_json::to_string(&presentation).unwrap();
        assert!(echoed.contains(r#""basic":true"#), "echoed: {echoed}");

        let ordinary = DicePresentationMetadata {
            basic: None,
            ..presentation
        };
        assert!(
            !serde_json::to_string(&ordinary).unwrap().contains("basic"),
            "an unset flag must not serialize at all",
        );
    }

    /// Back-compat proof for #244: `Roll` became a struct variant, and every
    /// already-released client sends the bare tag with no body at all. Both
    /// spellings a client can produce — no key, and an explicit `null` — must
    /// still land as a nameless roll rather than a deserialization error that
    /// would silently break the Roll button mid-deploy.
    #[test]
    fn test_deserialize_roll_without_saved_roll_name() {
        for json in [
            r#"{"type":"roll"}"#,
            r#"{"type":"roll","savedRollName":null}"#,
        ] {
            let msg: ClientMessage = serde_json::from_str(json)
                .unwrap_or_else(|err| panic!("{json} must deserialize: {err}"));
            assert!(
                matches!(msg, ClientMessage::Roll { saved_roll_name: None }),
                "{json} must be a nameless roll",
            );
        }
    }

    #[test]
    fn test_deserialize_roll_with_saved_roll_name() {
        let msg: ClientMessage = serde_json::from_str(
            r#"{"type":"roll","savedRollName":"Sneak Attack"}"#,
        ).unwrap();
        assert!(matches!(
            msg,
            ClientMessage::Roll { saved_roll_name: Some(name) } if name == "Sneak Attack"
        ));
    }

    #[test]
    fn test_deserialize_remove_player() {
        let msg: ClientMessage = serde_json::from_str(
            r#"{"type":"remove_player","playerId":"p2"}"#,
        ).unwrap();
        assert!(matches!(msg, ClientMessage::RemovePlayer { player_id } if player_id == "p2"));
    }

    #[test]
    fn test_serialize_presence_and_removal() {
        let presence = serde_json::to_string(&ServerMessage::PlayerPresenceChanged {
            player_id: "p2".into(),
            connected: false,
        }).unwrap();
        assert_eq!(presence, r#"{"type":"player_presence_changed","playerId":"p2","connected":false}"#);
        let removed = serde_json::to_string(&ServerMessage::RemovedFromRoom {
            reason: "Removed".into(),
        }).unwrap();
        assert!(removed.contains(r#""type":"removed_from_room""#));
    }

    #[test]
    fn test_serialize_room_state() {
        let msg = ServerMessage::RoomState {
            room_id: "abc123".to_string(),
            host_id: Some("p1".to_string()),
            local_player_id: Some("p1".to_string()),
            players: vec![PlayerInfo {
                id: "p1".to_string(),
                display_name: "Gandalf".to_string(),
                color: "#8B5CF6".to_string(),
                connected: true,
            }],
            dice: vec![],
            settings: RoomSettings::default(),
            config: crate::config::EngineConfig::current(),
        };
        let json = serde_json::to_string(&msg).unwrap();
        assert!(json.contains("\"type\":\"room_state\""));
        assert!(json.contains("\"roomId\":\"abc123\""));
        assert!(json.contains("\"displayName\":\"Gandalf\""));
        assert!(json.contains("\"hostId\":\"p1\""));
        assert!(json.contains("\"localPlayerId\":\"p1\""));
        assert!(json.contains("\"settings\":{\"version\":1}"));
        // Engine config rides along so the client never copies an engine literal.
        assert!(json.contains("\"config\":{"));
        assert!(json.contains("\"arenaHalfX\":4.5"));
    }

    #[test]
    fn test_room_settings_default_is_versioned() {
        let settings = RoomSettings::default();
        assert_eq!(settings.version, ROOM_SETTINGS_VERSION);
        assert!(settings.fields.is_empty());
    }

    #[test]
    fn test_room_settings_unknown_field_round_trips() {
        // A newer client sends a setting an older server doesn't know about.
        // It must deserialize (not crash) and round-trip through `fields`.
        let json = r#"{"version":2,"physicsMode":"arcade","theme":"neon"}"#;
        let settings: RoomSettings = serde_json::from_str(json).unwrap();
        assert_eq!(settings.version, 2);
        assert_eq!(settings.fields.get("physicsMode").unwrap(), "arcade");
        assert_eq!(settings.fields.get("theme").unwrap(), "neon");

        let reserialized = serde_json::to_string(&settings).unwrap();
        assert!(reserialized.contains("\"physicsMode\":\"arcade\""));
        assert!(reserialized.contains("\"theme\":\"neon\""));
    }

    #[test]
    fn test_deserialize_update_settings() {
        let json = r#"{"type":"update_settings","settings":{"version":1,"physicsMode":"gentle"}}"#;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        match msg {
            ClientMessage::UpdateSettings { settings } => {
                assert_eq!(settings.version, 1);
                assert_eq!(settings.fields.get("physicsMode").unwrap(), "gentle");
            }
            _ => panic!("Expected UpdateSettings message"),
        }
    }

    #[test]
    fn test_serialize_host_changed() {
        let msg = ServerMessage::HostChanged { host_id: "p2".to_string() };
        let json = serde_json::to_string(&msg).unwrap();
        assert!(json.contains("\"type\":\"host_changed\""));
        assert!(json.contains("\"hostId\":\"p2\""));
    }

    #[test]
    fn test_serialize_settings_updated() {
        let msg = ServerMessage::SettingsUpdated { settings: RoomSettings::default() };
        let json = serde_json::to_string(&msg).unwrap();
        assert!(json.contains("\"type\":\"settings_updated\""));
        assert!(json.contains("\"version\":1"));
    }

    #[test]
    fn test_serialize_physics_snapshot() {
        let msg = ServerMessage::PhysicsSnapshot {
            tick: 42,
            dice: vec![DiceSnapshot {
                id: "d1".to_string(),
                position: [1.0, 2.0, 3.0],
                rotation: [0.0, 0.0, 0.0, 1.0],
            }],
        };
        let json = serde_json::to_string(&msg).unwrap();
        assert!(json.contains("\"p\":[1.0,2.0,3.0]"));
        assert!(json.contains("\"r\":[0.0,0.0,0.0,1.0]"));
    }

    #[test]
    fn test_serialize_dice_knocked() {
        let msg = ServerMessage::DiceKnocked {
            dice_id: "d1".to_string(),
            position: [1.0, 0.5, 2.0],
            impact_speed: 6.5,
        };
        let json = serde_json::to_string(&msg).unwrap();
        assert!(json.contains("\"type\":\"dice_knocked\""));
        assert!(json.contains("\"diceId\":\"d1\""));
        assert!(json.contains("\"position\":[1.0,0.5,2.0]"));
        assert!(json.contains("\"impactSpeed\":6.5"));
    }

    #[test]
    fn test_deserialize_set_arena_with_and_without_area() {
        let read = |json| match serde_json::from_str::<ClientMessage>(json).unwrap() {
            ClientMessage::SetArena { aspect, area } => (aspect, area),
            other => panic!("Expected SetArena, got {other:?}"),
        };
        assert_eq!(read(r#"{"type":"set_arena","aspect":1.0,"area":225.0}"#), (1.0, Some(225.0)));
        // Clients that predate table sizes send only the shape.
        assert_eq!(read(r#"{"type":"set_arena","aspect":1.0}"#), (1.0, None));
    }

    #[test]
    #[allow(clippy::float_cmp)]
    fn test_deserialize_drag_start() {
        let json = r#"{"type":"drag_start","dieId":"d1","grabOffset":[0.1,0.0,-0.2],"worldPosition":[1.0,2.0,3.0]}"#;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        match msg {
            ClientMessage::DragStart { die_id, grab_offset, world_position } => {
                assert_eq!(die_id, "d1");
                assert_eq!(grab_offset, [0.1, 0.0, -0.2]);
                assert_eq!(world_position, [1.0, 2.0, 3.0]);
            }
            _ => panic!("Expected DragStart message"),
        }
    }

    #[test]
    #[allow(clippy::float_cmp)]
    fn test_deserialize_drag_move() {
        let json = r#"{"type":"drag_move","dieId":"d1","worldPosition":[2.0,2.0,4.0]}"#;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        match msg {
            ClientMessage::DragMove { die_id, world_position } => {
                assert_eq!(die_id, "d1");
                assert_eq!(world_position, [2.0, 2.0, 4.0]);
            }
            _ => panic!("Expected DragMove message"),
        }
    }

    #[test]
    #[allow(clippy::float_cmp)]
    fn test_deserialize_drag_end() {
        let json = r#"{"type":"drag_end","dieId":"d1","velocityHistory":[{"position":[1.0,2.0,3.0],"time":0.0},{"position":[2.0,2.0,4.0],"time":16.7}]}"#;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        match msg {
            ClientMessage::DragEnd { die_id, velocity_history } => {
                assert_eq!(die_id, "d1");
                assert_eq!(velocity_history.len(), 2);
                assert_eq!(velocity_history[0].position, [1.0, 2.0, 3.0]);
            }
            _ => panic!("Expected DragEnd message"),
        }
    }

    #[test]
    #[allow(clippy::float_cmp)]
    fn test_deserialize_motion_field() {
        let json = r#"{"type":"motion_field","field":[1.5,-2.0,0.5]}"#;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        match msg {
            ClientMessage::MotionField { field, angular_accel } => {
                assert_eq!(field, [1.5, -2.0, 0.5]);
                assert_eq!(angular_accel, [0.0, 0.0, 0.0]);
            }
            _ => panic!("Expected MotionField message"),
        }
    }

    #[test]
    fn test_deserialize_motion_field_with_angular_accel() {
        let json = r#"{"type":"motion_field","field":[0,0,0],"angularAccel":[3,-4,5]}"#;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        match msg {
            ClientMessage::MotionField { field, angular_accel } => {
                assert_eq!(field, [0.0, 0.0, 0.0]);
                assert_eq!(angular_accel, [3.0, -4.0, 5.0]);
            }
            _ => panic!("Expected MotionField message"),
        }
    }

    #[test]
    fn test_serialize_error() {
        let msg = ServerMessage::Error {
            code: "ROOM_FULL".to_string(),
            message: "Room is full (8/8 players)".to_string(),
        };
        let json = serde_json::to_string(&msg).unwrap();
        assert!(json.contains("ROOM_FULL"));
    }
}
