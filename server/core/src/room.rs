use std::collections::{HashMap, HashSet};
use std::time::Duration;
// Clock seam (epic #111): std::time::Instant panics at runtime on wasm; web-time
// re-exports std on native and uses the Performance API on wasm.
use web_time::Instant;
use rapier3d::prelude::RigidBodyHandle;
use crate::messages::{
    DicePresentationMetadata, DiceSnapshot, DiceState, DiceType, DieResult, RoomSettings,
    ServerMessage, SpawnDiceEntry, VelocityHistoryEntry,
};
use crate::player::{PendingRoll, Player};
use crate::sink::MessageSink;
use crate::physics::{
    ArenaBounds, PhysicsWorld, REST_DURATION_MS, MAX_DICE_VELOCITY,
    DRAG_FOLLOW_SPEED, DRAG_DISTANCE_BOOST, DRAG_DISTANCE_THRESHOLD,
    DRAG_ROLL_FACTOR, DRAG_ANGULAR_RESPONSE, DRAG_RELEASE_ANGULAR_DAMPING,
    DRAG_WALL_MARGIN, SETTLED_ORIENTATION_KNOCK_ANGLE,
    THROW_VELOCITY_SCALE, THROW_UPWARD_BOOST, MIN_THROW_SPEED, MAX_THROW_SPEED,
    ESCAPE_RESET_MIN_Y, ESCAPE_RESET_MAX_Y,
    MOTION_FIELD_MAX_ACCEL, MOTION_FIELD_MAX_ANGULAR_ACCEL,
    MOTION_FIELD_MAX_ANGULAR_SPEED, MOTION_FIELD_STALE_MS, TICK_DT,
};
use crate::dice::{clamp_position_within, clamp_spawn_position, create_dice_body_with_material, generate_roll_impulse, generate_roll_spin, generate_spawn_position};
use crate::face_detection::{detect_face_value, turn_to_face};
use log::warn;

/// Result of a single [`Room::physics_tick`]: `(snapshot, newly_settled, knocked)`.
/// - `snapshot`: the physics snapshot to broadcast this tick (if any dice qualify).
/// - `newly_settled`: `(dice_id, face_value)` for dice that came to rest this tick.
/// - `knocked`: `(dice_id, impact_speed)` for settled dice bumped back into motion this tick.
pub type PhysicsTickResult = (Option<ServerMessage>, Vec<(String, u32)>, Vec<(String, f32)>);

/// Typed error variants returned by Room methods.
/// Use `.code()` when the wire-protocol error code string is needed (e.g. sending to client).
#[derive(Debug, Clone, PartialEq)]
pub enum RoomError {
    RoomFull,
    InvalidName,
    DiceLimit,
    PlayerNotFound,
    DieNotFound,
    NotOwner,
    AlreadyDragged,
    NotDragger,
    NotDragging,
    /// A client-supplied dice id violates the shared server-safe identifier
    /// contract enforced before any room or physics mutation.
    InvalidDiceId,
    DuplicateDiceId,
    DuplicateInventoryDie,
    NotHost,
    /// Device-motion input is disabled for this room (`motionControl == off`), or
    /// the sender is not permitted to affect any dice under the current policy.
    MotionNotAllowed,
    /// A reconnect bearer credential matched an authenticated seat, but the
    /// current connection is not authenticated as that same user.
    ReconnectUnauthorized,
    /// Hosts may remove guests, but not themselves.
    CannotRemoveSelf,
}

impl RoomError {
    /// Returns the wire-protocol error code string for this error.
    /// These strings are sent to clients and must remain stable.
    #[must_use]
    pub fn code(&self) -> &'static str {
        match self {
            RoomError::RoomFull => "ROOM_FULL",
            RoomError::InvalidName => "INVALID_NAME",
            RoomError::DiceLimit => "DICE_LIMIT",
            RoomError::PlayerNotFound => "PLAYER_NOT_FOUND",
            RoomError::DieNotFound => "DIE_NOT_FOUND",
            RoomError::NotOwner => "NOT_OWNER",
            RoomError::AlreadyDragged => "ALREADY_DRAGGED",
            RoomError::NotDragger => "NOT_DRAGGER",
            RoomError::NotDragging => "NOT_DRAGGING",
            RoomError::InvalidDiceId => "INVALID_DICE_ID",
            RoomError::DuplicateDiceId => "DUPLICATE_DICE_ID",
            RoomError::DuplicateInventoryDie => "DUPLICATE_INVENTORY_DIE",
            RoomError::NotHost => "NOT_HOST",
            RoomError::MotionNotAllowed => "MOTION_NOT_ALLOWED",
            RoomError::ReconnectUnauthorized => "RECONNECT_UNAUTHORIZED",
            RoomError::CannotRemoveSelf => "CANNOT_REMOVE_SELF",
        }
    }
}

impl std::fmt::Display for RoomError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let msg = match self {
            RoomError::RoomFull => "Room is full",
            RoomError::InvalidName => "Display name must be 1-20 characters",
            RoomError::DiceLimit => "Table is full (max 30 dice)",
            RoomError::PlayerNotFound => "Player not found",
            RoomError::DieNotFound => "Die not found",
            RoomError::NotOwner => "You don't own this die",
            RoomError::AlreadyDragged => "Die is already being dragged",
            RoomError::NotDragger => "You are not the one dragging this die",
            RoomError::NotDragging => "Die is not being dragged",
            RoomError::InvalidDiceId => "Dice ID must be 1-160 bytes, start with an ASCII letter or digit, and contain only letters, digits, '.', '_', ':', '/', '@', or '-'",
            RoomError::DuplicateDiceId => "Duplicate dice ID in spawn request",
            RoomError::DuplicateInventoryDie => "That inventory die is already on the table",
            RoomError::NotHost => "Only the host can change room settings",
            RoomError::MotionNotAllowed => "Motion input is not allowed in this room",
            RoomError::ReconnectUnauthorized => "Reconnect credential does not belong to this user",
            RoomError::CannotRemoveSelf => "The host cannot remove themselves",
        };
        write!(f, "{msg}")
    }
}

impl std::error::Error for RoomError {}

pub const MAX_PLAYERS: usize = 8;
pub const MAX_DICE: usize = 30;
/// Maximum UTF-8 byte length for a client-supplied dice identifier.
pub const MAX_DICE_ID_BYTES: usize = 160;
pub const IDLE_TIMEOUT_SECS: u64 = 1800; // 30 minutes
pub const SNAPSHOT_DIVISOR: u64 = 1; // 1 = every tick (60Hz), 2 = 30Hz, 3 = 20Hz
/// How long a disconnected player's seat (identity, dice, host status) is held
/// so they can rejoin without losing their place. See the room-lifecycle policy
/// in `docs/guides/server.md`.
pub const RECONNECT_GRACE_SECS: u64 = 600; // 10 minutes
/// Settings key holding the host-configurable player cap.
pub const PLAYER_CAP_SETTING: &str = "playerCap";
/// Settings key holding the host-configurable device-motion policy. Value is one
/// of `off` / `own_dice` / `room` (see [`MotionControl`]).
pub const MOTION_CONTROL_SETTING: &str = "motionControl";
/// Settings key holding the id of the delegated roller — the single player the
/// host grants control of every die on the table (drag and motion). Absent (or
/// null) means no active roller. Host-only, like every setting (#73).
pub const ROLLER_SETTING: &str = "roller";
/// Settings key holding the room's shared visual theme id — the environment
/// (floor/walls/lighting) and tray look every client applies from `room_state`.
/// Personal dice skins (inventory identity) stay per-player and are unaffected.
/// Host-only, like every setting (#75). The value is an opaque theme id resolved
/// against the client-side theme registry; the server does not know the theme
/// catalog, so validation — and graceful fallback for an unknown id — is
/// client-side. Absent means clients keep their own personal theme. Also surfaced
/// in the public room listing (#79) as `themeId`.
pub const THEME_SETTING: &str = "themeId";
/// Settings key holding the room's discovery visibility (#79). Value is the wire
/// string `public` or `unlisted`; anything else (including absent) is treated as
/// `unlisted`, so a room is private-by-default and never appears in the public
/// listing until the host explicitly opts in.
pub const VISIBILITY_SETTING: &str = "visibility";
/// Wire value marking a room as publicly discoverable via `GET /api/rooms`.
pub const VISIBILITY_PUBLIC: &str = "public";
/// Settings key holding the host-chosen display name shown in the public room
/// browser (#79). Optional; sanitized and length-capped on read.
pub const ROOM_NAME_SETTING: &str = "roomName";
/// Maximum number of characters retained from a host-supplied room name. Longer
/// names are truncated on read so the listing can never be spammed with an
/// oversized string.
pub const ROOM_NAME_MAX_LEN: usize = 40;

/// How many completed rolls a room retains for out-of-band read-only surfaces
/// (the Discord room advert, #244). Small and fixed: this is a display tail, not
/// a log — durable roll history is the roll reporter's job, and the bound keeps
/// per-room memory flat no matter how long a room lives.
pub const RECENT_ROLL_HISTORY: usize = 5;

/// Characters retained from a client-supplied saved-roll name (#244).
///
/// Matched to [`ROOM_NAME_MAX_LEN`], the room's other free-form client-supplied
/// display string: both are truncated rather than rejected, because refusing an
/// otherwise valid action over a cosmetic label would be a worse failure than
/// showing a clipped one. The bound exists so the retained tail stays flat — a
/// client can send megabytes per roll, and [`RECENT_ROLL_HISTORY`] alone only
/// caps the number of entries, not their size.
pub const SAVED_ROLL_NAME_MAX_LEN: usize = 40;

/// Collapse client-supplied display text to a single trimmed line and truncate
/// it to `max_len` characters (never mid-codepoint).
///
/// Shared by [`sanitize_room_name`] and [`sanitize_saved_roll_name`] so the two
/// free-form strings the room retains cannot drift apart in what they strip.
/// This bounds and normalizes; it does **not** escape for any downstream
/// renderer — Discord escaping is `discord::render_embed_text`'s job.
#[must_use]
fn collapse_display_text(raw: &str, max_len: usize) -> String {
    raw.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max_len)
        .collect()
}

/// Sanitize a client-supplied saved-roll name on ingestion: collapsed to one
/// trimmed line and truncated to [`SAVED_ROLL_NAME_MAX_LEN`] characters.
///
/// Returns `None` when nothing survives, so "sent whitespace" and "sent
/// nothing" become the same bounded state and no display surface has to render
/// an empty label.
#[must_use]
pub fn sanitize_saved_roll_name(raw: Option<&str>) -> Option<String> {
    let cleaned = collapse_display_text(raw?, SAVED_ROLL_NAME_MAX_LEN);
    (!cleaned.is_empty()).then_some(cleaned)
}

/// Validate the shared dice identifier contract before any physics allocation
/// or room mutation. UUID/client ids and versioned catalog-derived ids are both
/// supported; control characters, whitespace, Unicode, and shell/JSON-hostile
/// punctuation are rejected.
#[must_use]
pub fn is_valid_dice_id(id: &str) -> bool {
    if id.is_empty() || id.len() > MAX_DICE_ID_BYTES {
        return false;
    }

    let mut bytes = id.bytes();
    let Some(first) = bytes.next() else {
        return false;
    };
    first.is_ascii_alphanumeric()
        && bytes.all(|byte| {
            byte.is_ascii_alphanumeric()
                || matches!(byte, b'.' | b'_' | b':' | b'/' | b'@' | b'-')
        })
}

/// A single entry in the public room browser listing (`GET /api/rooms`, #79).
/// Serialized with camelCase field names per the JSON protocol convention.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct RoomListing {
    #[serde(rename = "roomId")]
    pub room_id: String,
    /// Host-chosen display name, or `null` when unset (client falls back to id).
    pub name: Option<String>,
    #[serde(rename = "playerCount")]
    pub player_count: usize,
    /// Active theme id, or `null` when the host has not set one.
    #[serde(rename = "themeId")]
    pub theme_id: Option<String>,
}

/// Sanitize a host-supplied room name for the public listing: strip control
/// characters, collapse to a single trimmed line, and truncate to
/// [`ROOM_NAME_MAX_LEN`] characters (on a char boundary).
#[must_use]
pub fn sanitize_room_name(raw: &str) -> String {
    collapse_display_text(raw, ROOM_NAME_MAX_LEN)
}

/// Host-controlled policy governing which dice a player's device-motion
/// (shake/gravity) input may affect. Stored in [`RoomSettings`] under
/// [`MOTION_CONTROL_SETTING`] and enforced server-side by
/// [`Room::set_motion_field`] via [`Room::can_apply_motion`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MotionControl {
    /// Motion input is disabled room-wide; no dice respond to shake/gravity.
    Off,
    /// A player's motion input affects only the dice they own.
    OwnDice,
    /// A player's motion input affects every die on the table. Pairs with the
    /// delegated-roller role (#73), which will further narrow *who* may drive
    /// room-wide motion; until then any player's motion moves all dice.
    Room,
}

impl MotionControl {
    /// The default policy for a fresh room: motion is scoped to your own dice.
    /// The least-surprising middle ground — shake works, but never disturbs
    /// another player's dice unless the host opts into room-wide motion.
    pub const DEFAULT: Self = Self::OwnDice;

    /// Parse the wire value (`off` / `own_dice` / `room`). Unknown/malformed
    /// values fall back to [`MotionControl::DEFAULT`] so a newer client's value
    /// never crashes an older server.
    #[must_use]
    pub fn from_wire(value: Option<&str>) -> Self {
        match value {
            Some("off") => Self::Off,
            Some("own_dice") => Self::OwnDice,
            Some("room") => Self::Room,
            _ => Self::DEFAULT,
        }
    }

    /// The wire value for this policy.
    #[must_use]
    pub fn as_wire(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::OwnDice => "own_dice",
            Self::Room => "room",
        }
    }
}

/// Outcome of a successful [`Room::join`]: the effective player id to use for
/// the rest of the connection and whether this reclaimed a held seat.
#[derive(Debug, Clone, PartialEq)]
pub struct JoinResult {
    pub player_id: String,
    pub reconnected: bool,
}

/// Result of [`Room::mark_disconnected`]. `new_host` is `Some` only when the
/// disconnect triggered a host transfer to another connected player.
#[derive(Debug, Clone, PartialEq)]
pub struct DisconnectOutcome {
    pub new_host: Option<String>,
}

/// Result of [`Room::expire_grace_players`]: players (and their dice) whose
/// grace window elapsed, plus any host transfer the removals triggered.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct GraceExpiry {
    pub removed_players: Vec<String>,
    pub removed_dice: Vec<String>,
    pub new_host: Option<String>,
}

/// An accepted explicit `Roll` command. This is host-internal state and does
/// not alter the public WebSocket message shape.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartedRoll {
    pub generation: u64,
    pub dice_ids: Vec<String>,
}

/// A completed explicit roll consumed from the room exactly once.
///
/// Deliberately carries **no** saved-roll name (#244). This is the authority
/// event the native server persists as durable roll history; the saved-roll
/// name is unverified client display text, so it stops at the room's in-memory
/// display tail ([`RecentRoll`]) and never enters the authoritative record.
#[derive(Debug, Clone)]
pub struct CompletedRoll {
    pub player_id: String,
    /// Supabase user id captured when the explicit roll started. `None` stays
    /// guest even if the seat authenticates later during reconnect.
    pub user_id: Option<String>,
    pub generation: u64,
    pub results: Vec<DieResult>,
    pub total: u32,
}

/// One die of a [`RecentRoll`], carrying enough to name the die and judge a crit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RecentRollDie {
    pub dice_type: DiceType,
    pub face_value: u32,
}

/// A completed roll retained in the room's bounded recent-roll ring. The
/// roller's display name is snapshotted at completion so the entry stays
/// readable after that player leaves the room.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecentRoll {
    /// Per-room, 1-based, strictly increasing roll number, assigned when the
    /// roll completes and never reused (#255).
    ///
    /// The ring itself holds only [`RECENT_ROLL_HISTORY`] entries, so a reader
    /// that samples it periodically (the Discord session-thread roll log) cannot
    /// tell "nothing new" from "more rolls happened than the ring can hold"
    /// using the entries alone. The sequence makes that observable: a reader
    /// keeps a high-water mark and, if the oldest *unseen* entry's sequence is
    /// more than one past it, knows exactly that rolls it never saw were
    /// evicted. Room-scoped rather than global so it stays meaningful (and
    /// small) per session, and it is a plain counter — nothing authoritative
    /// keys on it.
    pub sequence: u64,
    pub player_id: String,
    pub player_name: String,
    /// The saved roll this came from, already sanitized and length-capped by
    /// [`sanitize_saved_roll_name`] (#244). `None` for a plain roll. Still
    /// unescaped client text — a renderer must run it through its own escaper.
    pub saved_roll_name: Option<String>,
    pub dice: Vec<RecentRollDie>,
    pub total: u32,
}

pub struct DragState {
    pub dragger_id: String,
    pub grab_offset: [f32; 3],
    pub target_position: [f32; 3],
}

pub struct ServerDie {
    pub id: String,
    pub owner_id: String,
    pub dice_type: DiceType,
    pub presentation: Option<DicePresentationMetadata>,
    pub position: [f32; 3],
    pub rotation: [f32; 4], // quaternion [x, y, z, w]
    pub is_rolling: bool,
    pub face_value: Option<u32>,
    pub body_handle: Option<RigidBodyHandle>,
    pub rest_start_tick: Option<u64>,
    pub drag_state: Option<DragState>,
    pub last_snapshot_position: [f32; 3],
    /// Orientation (quaternion `[x, y, z, w]`) captured when this die last settled,
    /// or `None` while rolling/dragged. Baseline for the quasi-static tip check in
    /// [`Room::wake_knocked_dice`]: a settled die that rotates past
    /// [`SETTLED_ORIENTATION_KNOCK_ANGLE`] from it has changed face and must
    /// re-detect, even if it never crossed the velocity knock thresholds.
    pub settled_rotation: Option<[f32; 4]>,
    /// Result this die must still show once it stops, because the table was resized
    /// or the die was carried to another one, and nobody rolled it. Cleared as soon
    /// as the table is still, or by the next roll, drag or shake.
    pub kept_face: Option<u32>,
}

impl ServerDie {
    /// Put a moved die back through the settle pipeline, like every other wake path
    /// (roll, escape-reset, knock), so its new position reaches clients.
    fn resume_rolling(&mut self) {
        self.is_rolling = true;
        self.face_value = None;
        self.rest_start_tick = None;
        self.settled_rotation = None;
    }
}

pub struct DiceSpawnRequest {
    pub id: String,
    pub dice_type: DiceType,
    pub presentation: Option<DicePresentationMetadata>,
    /// Explicit resting position for a carried die (Shared-ADR-005). `None` uses
    /// the deterministic drop grid.
    pub position: Option<[f32; 3]>,
    /// Explicit resting orientation `[x, y, z, w]` for a carried die. `None` uses
    /// the random spawn rotation.
    pub rotation: Option<[f32; 4]>,
}

impl From<SpawnDiceEntry> for DiceSpawnRequest {
    fn from(entry: SpawnDiceEntry) -> Self {
        Self {
            id: entry.id,
            dice_type: entry.dice_type,
            presentation: entry.presentation,
            position: entry.position,
            rotation: entry.rotation,
        }
    }
}

impl From<(String, DiceType)> for DiceSpawnRequest {
    fn from((id, dice_type): (String, DiceType)) -> Self {
        Self {
            id,
            dice_type,
            presentation: None,
            position: None,
            rotation: None,
        }
    }
}

/// Clamp an impulse vector to at most `max_magnitude` world units, preserving
/// direction. Vectors already within bounds (and the zero vector) pass through.
fn clamp_impulse(impulse: [f32; 3], max_magnitude: f32) -> [f32; 3] {
    let mag = impulse[0].mul_add(impulse[0], impulse[1].mul_add(impulse[1], impulse[2] * impulse[2])).sqrt();
    if mag > max_magnitude && mag > 0.0 {
        let scale = max_magnitude / mag;
        [impulse[0] * scale, impulse[1] * scale, impulse[2] * scale]
    } else {
        impulse
    }
}

/// Whether `position` is far enough outside the room's arena (`bounds` plus the
/// horizontal [`crate::physics::ESCAPE_RESET_MARGIN`], and the fixed vertical
/// [`ESCAPE_RESET_MIN_Y`]/[`ESCAPE_RESET_MAX_Y`]) that the die must be recovered.
fn is_outside_escape_bounds(position: [f32; 3], bounds: &ArenaBounds) -> bool {
    position[0].abs() > bounds.escape_half_x()
        || position[2].abs() > bounds.escape_half_z()
        || position[1] < ESCAPE_RESET_MIN_Y
        || position[1] > ESCAPE_RESET_MAX_Y
}

/// Angle (radians, in `[0, π]`) between two unit quaternions `[x, y, z, w]`,
/// i.e. the magnitude of the rotation that carries one orientation onto the other.
/// Sign-agnostic (`q` and `-q` are the same orientation).
fn quat_angle(a: [f32; 4], b: [f32; 4]) -> f32 {
    let dot = a[0].mul_add(b[0], a[1].mul_add(b[1], a[2].mul_add(b[2], a[3] * b[3])));
    // cos(θ/2) = |a·b| for unit quaternions; clamp guards f32 drift past ±1.
    2.0 * dot.abs().min(1.0).acos()
}

pub struct Room {
    pub id: String,
    pub players: HashMap<String, Player>,
    pub dice: HashMap<String, ServerDie>,
    pub last_activity: Instant,
    pub is_simulating: bool,
    pub is_sim_running: bool,
    pub tick_count: u64,
    pub physics: PhysicsWorld,
    /// This room's arena footprint. The native multiplayer server uses
    /// [`ArenaBounds::default`] (fixed 9:16); the in-browser solo room uses an
    /// aspect-fitted footprint. Drives the physics walls, escape recovery, and the
    /// `EngineConfig` shipped on `room_state.config`.
    pub bounds: ArenaBounds,
    /// Table the host chose while dice were in play. Applied once they stop.
    waiting_arena: Option<ArenaBounds>,
    /// The current host (room creator, then oldest remaining player on transfer).
    /// `None` only when the room is empty.
    pub host_id: Option<String>,
    /// Host-controlled, versioned room settings (physics mode, theme, roller, ...).
    pub settings: RoomSettings,
    /// Monotonic counter used to assign `Player::join_order`.
    next_join_seq: u64,
    /// Oldest-first ring of the last [`RECENT_ROLL_HISTORY`] completed rolls.
    /// Private so the cap cannot be bypassed; read via [`Room::recent_rolls`].
    recent_rolls: Vec<RecentRoll>,
    /// Monotonic counter behind [`RecentRoll::sequence`]. Counts every roll the
    /// ring ever accepted, including the ones it has since evicted, which is
    /// what makes ring overflow detectable by an out-of-band reader (#255).
    next_roll_seq: u64,
}

/// A die lying still, with the corners of the upright box around it.
struct RestingDie {
    id: String,
    handle: RigidBodyHandle,
    at: [f32; 3],
    min: [f32; 3],
    max: [f32; 3],
}

/// Floor covered by a die: least X, greatest X, least Z, greatest Z.
type Floor = [f32; 4];

fn floors_touch(a: Floor, b: Floor) -> bool {
    const GAP: f32 = 0.03;
    a[0] < b[1] + GAP && b[0] < a[1] + GAP && a[2] < b[3] + GAP && b[2] < a[3] + GAP
}

impl RestingDie {
    fn floor_at(&self, x: f32, z: f32) -> Floor {
        [x + self.min[0] - self.at[0], x + self.max[0] - self.at[0], z + self.min[2] - self.at[2], z + self.max[2] - self.at[2]]
    }

    fn is_over(&self, other: &Self) -> bool {
        floors_touch(self.floor_at(self.at[0], self.at[2]), other.floor_at(other.at[0], other.at[2]))
    }
}

/// Free floor for each die in turn, clear of `taken` and of each other: the nearest
/// to where it is. `None` when the floor is full.
#[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss)] // a few hundred steps at most
fn find_spots(dice: &[RestingDie], mut taken: Vec<Floor>, bounds: &ArenaBounds) -> Vec<Option<[f32; 2]>> {
    const STEP: f32 = 0.2;
    const WALL_GAP: f32 = 0.05;
    dice.iter().map(|die| {
        let size = die.floor_at(0.0, 0.0);
        let (min_x, max_x) = (WALL_GAP - bounds.half_x - size[0], bounds.half_x - WALL_GAP - size[1]);
        let (min_z, max_z) = (WALL_GAP - bounds.half_z - size[2], bounds.half_z - WALL_GAP - size[3]);
        if min_x > max_x || min_z > max_z {
            return None;
        }
        let near = clamp_position_within(die.at, bounds, DRAG_WALL_MARGIN);
        let cost = |x: f32, z: f32| (x - near[0]).powi(2) + (z - near[2]).powi(2);
        let mut best = None;
        let mut least = f32::INFINITY;
        let mut consider = |x: f32, z: f32| {
            let cost = cost(x, z);
            if cost < least && !taken.iter().any(|floor| floors_touch(die.floor_at(x, z), *floor)) {
                least = cost;
                best = Some([x, z]);
            }
        };
        consider(near[0].clamp(min_x, max_x), near[2].clamp(min_z, max_z));
        for row in 0..=((max_z - min_z) / STEP) as usize {
            for column in 0..=((max_x - min_x) / STEP) as usize {
                consider(min_x + column as f32 * STEP, min_z + row as f32 * STEP);
            }
        }
        if let Some([x, z]) = best {
            taken.push(die.floor_at(x, z));
        }
        best
    }).collect()
}

impl Room {
    /// Create a room with the given arena `bounds`. The physics world is built to
    /// match, and `bounds` rides on every `room_state.config`. The native server
    /// passes [`ArenaBounds::default`]; the solo wasm room passes an aspect-fit.
    #[must_use]
    pub fn new(id: String, bounds: ArenaBounds) -> Self {
        Self {
            id,
            players: HashMap::new(),
            dice: HashMap::new(),
            last_activity: Instant::now(),
            is_simulating: false,
            is_sim_running: false,
            tick_count: 0,
            physics: PhysicsWorld::with_bounds(bounds),
            bounds,
            host_id: None,
            settings: RoomSettings::default(),
            next_join_seq: 0,
            recent_rolls: Vec::new(),
            next_roll_seq: 0,
            waiting_arena: None,
        }
    }

    /// The room's recent completed rolls, oldest first, capped at
    /// [`RECENT_ROLL_HISTORY`]. Read-only view for out-of-band surfaces such as
    /// the Discord room advert (#244).
    #[must_use]
    pub fn recent_rolls(&self) -> &[RecentRoll] {
        &self.recent_rolls
    }

    /// Returns true if `player_id` is the current host of this room.
    #[must_use]
    pub fn is_host(&self, player_id: &str) -> bool {
        self.host_id.as_deref() == Some(player_id)
    }

    #[must_use]
    pub fn player_count(&self) -> usize {
        self.players.len()
    }

    #[must_use]
    pub fn dice_count(&self) -> usize {
        self.dice.len()
    }

    /// The effective player cap: the host-configurable `playerCap` setting,
    /// clamped to `1..=MAX_PLAYERS`, defaulting to `MAX_PLAYERS` when unset or
    /// malformed.
    #[must_use]
    pub fn player_cap(&self) -> usize {
        self.settings.fields.get(PLAYER_CAP_SETTING)
            .and_then(serde_json::Value::as_u64)
            .and_then(|n| usize::try_from(n).ok())
            .map_or(MAX_PLAYERS, |n| n.clamp(1, MAX_PLAYERS))
    }

    /// The room's current device-motion policy, read from settings (defaults to
    /// [`MotionControl::DEFAULT`] when unset or malformed).
    #[must_use]
    pub fn motion_control(&self) -> MotionControl {
        MotionControl::from_wire(
            self.settings.fields.get(MOTION_CONTROL_SETTING)
                .and_then(serde_json::Value::as_str),
        )
    }

    /// The id of the currently delegated roller, if one is assigned **and** still
    /// present in the room. Resolving through the live player set makes the role
    /// hold through a disconnected roller's reconnect grace window (their seat is
    /// retained for [`RECONNECT_GRACE_SECS`]) yet auto-revert the instant that
    /// seat is finally removed — no extra bookkeeping, and a stale/unknown id
    /// therefore grants control to nobody.
    #[must_use]
    pub fn roller_id(&self) -> Option<&str> {
        self.settings.fields.get(ROLLER_SETTING)
            .and_then(serde_json::Value::as_str)
            .filter(|id| self.players.contains_key(*id))
    }

    /// True when `player_id` is the active delegated roller (#73).
    #[must_use]
    pub fn is_roller(&self, player_id: &str) -> bool {
        self.roller_id() == Some(player_id)
    }

    /// Whether this room is publicly discoverable via `GET /api/rooms` (#79).
    /// Rooms are unlisted by default; only a host who sets `visibility = "public"`
    /// opts in.
    #[must_use]
    pub fn is_public(&self) -> bool {
        self.settings
            .fields
            .get(VISIBILITY_SETTING)
            .and_then(serde_json::Value::as_str)
            == Some(VISIBILITY_PUBLIC)
    }

    /// The host-chosen display name for the public browser, sanitized (control
    /// characters stripped, trimmed) and truncated to [`ROOM_NAME_MAX_LEN`]
    /// characters. Returns `None` when unset or empty after sanitizing, in which
    /// case the client falls back to the room id.
    #[must_use]
    pub fn room_name(&self) -> Option<String> {
        self.settings
            .fields
            .get(ROOM_NAME_SETTING)
            .and_then(serde_json::Value::as_str)
            .map(sanitize_room_name)
            .filter(|name| !name.is_empty())
    }

    /// The room's shared visual theme id, if the host has set one (#75). Opaque
    /// to the server — resolved against the client theme registry — so any
    /// non-empty string round-trips. `None` (absent or empty) means clients use
    /// their own personal theme. Also surfaced in the public listing (#79).
    #[must_use]
    pub fn theme_id(&self) -> Option<&str> {
        self.settings.fields.get(THEME_SETTING)
            .and_then(serde_json::Value::as_str)
            .filter(|id| !id.is_empty())
    }

    /// Build a public-listing entry for this room, or `None` when the room is
    /// unlisted. Player count and theme reflect current room state at call time.
    #[must_use]
    pub fn public_listing(&self) -> Option<RoomListing> {
        if !self.is_public() {
            return None;
        }
        Some(RoomListing {
            room_id: self.id.clone(),
            name: self.room_name(),
            player_count: self.player_count(),
            theme_id: self.theme_id().map(str::to_string),
        })
    }

    /// Policy check: may `player_id`'s device-motion input affect `die` right now?
    ///
    /// The delegated roller (#73) controls every die on the table, so under the
    /// `own_dice` policy they are additionally granted room-wide motion. A room
    /// with motion `off` still wins over the roller — that channel is disabled
    /// for everyone. Delegation is additive: a die's owner never loses control of
    /// their own dice.
    #[must_use]
    pub fn can_apply_motion(&self, player_id: &str, die: &ServerDie) -> bool {
        match self.motion_control() {
            MotionControl::Off => false,
            MotionControl::OwnDice => self.is_roller(player_id) || die.owner_id == player_id,
            MotionControl::Room => true,
        }
    }

    /// Latch `player_id`'s device-motion field (Shared-ADR-010): the continuous
    /// tilt-and-shake acceleration (U/s², world space) applied every tick to
    /// the dice the sender may affect under the room's `motionControl` policy. The
    /// field is clamped to `MOTION_FIELD_MAX_ACCEL` and stored on the player;
    /// [`Room::apply_motion_forces`] integrates it each tick until a new field
    /// arrives or it goes stale (`MOTION_FIELD_STALE_MS`). A zero field stops the
    /// player's motion immediately.
    ///
    /// A non-zero field (re)starts the simulation loop so an idle room wakes.
    ///
    /// # Errors
    ///
    /// - `PlayerNotFound` if `player_id` is not in the room.
    /// - `MotionNotAllowed` if motion is disabled room-wide (`motionControl == off`).
    pub fn set_motion_field(
        &mut self,
        player_id: &str,
        field: [f32; 3],
    ) -> Result<(), RoomError> {
        self.set_motion_field_with_angular(player_id, field, [0.0, 0.0, 0.0])
    }

    /// Latch linear and shake-derived angular motion together. Kept separate from
    /// `set_motion_field` so existing core callers retain source compatibility.
    pub fn set_motion_field_with_angular(
        &mut self,
        player_id: &str,
        field: [f32; 3],
        angular_accel: [f32; 3],
    ) -> Result<(), RoomError> {
        if !self.players.contains_key(player_id) {
            return Err(RoomError::PlayerNotFound);
        }
        if self.motion_control() == MotionControl::Off {
            return Err(RoomError::MotionNotAllowed);
        }

        // Clamp so a miscalibrated/malicious client cannot fling dice; the per-tick
        // MAX_DICE_VELOCITY clamp is the final bound on the resulting speed.
        let clamped = clamp_impulse(field, MOTION_FIELD_MAX_ACCEL);
        let angular_clamped = clamp_impulse(angular_accel, MOTION_FIELD_MAX_ANGULAR_ACCEL);
        let is_active = clamped != [0.0, 0.0, 0.0]
            || angular_clamped != [0.0, 0.0, 0.0];

        let player = self.players.get_mut(player_id)
            .expect("player exists: contains_key checked above");
        player.motion_field = clamped;
        player.motion_angular_accel = angular_clamped;
        player.motion_field_at = Some(Instant::now());

        // A live field must keep (or start) the physics loop so the movement — and
        // the eventual re-settle when it stops — is simulated and broadcast.
        if is_active {
            self.is_simulating = true;
        }
        self.touch();
        Ok(())
    }

    /// Integrate every player's latched motion field into their own dice for this
    /// tick (Shared-ADR-010). Runs before `step()`, like [`Room::apply_drag_forces`].
    ///
    /// For each player whose field is non-zero and fresher than
    /// `MOTION_FIELD_STALE_MS`, applies `field × `[`TICK_DT`] as a mass-scaled
    /// velocity delta to the dice they may affect under `can_apply_motion`.
    /// Settled dice are re-woken later by [`Room::wake_knocked_dice`] only after
    /// physics proves that the field actually moved or tipped them. This matters
    /// for persistent tilt: a supported die must be allowed to remain settled.
    fn motion_field_is_fresh_and_nonzero(player: &Player, now: Instant) -> bool {
        let Some(at) = player.motion_field_at else {
            return false;
        };
        (player.motion_field != [0.0, 0.0, 0.0]
            || player.motion_angular_accel != [0.0, 0.0, 0.0])
            && now.saturating_duration_since(at)
                < Duration::from_millis(MOTION_FIELD_STALE_MS)
    }

    /// Whether a fresh field currently targets at least one die under room policy.
    fn has_active_motion_field(&self, now: Instant) -> bool {
        self.players.iter().any(|(player_id, player)| {
            Self::motion_field_is_fresh_and_nonzero(player, now)
                && self.dice.values().any(|die| self.can_apply_motion(player_id, die))
        })
    }

    fn apply_motion_forces(&mut self) {
        let now = Instant::now();

        // Snapshot the active (player_id, field) pairs so the dice mutation below
        // does not hold a borrow of `self.players`.
        let active: Vec<(String, [f32; 3], [f32; 3])> = self.players.iter()
            .filter_map(|(id, p)| {
                if !Self::motion_field_is_fresh_and_nonzero(p, now) {
                    return None;
                }
                Some((id.clone(), p.motion_field, p.motion_angular_accel))
            })
            .collect();

        for (player_id, field, angular_accel) in active {
            let delta_v = [field[0] * TICK_DT, field[1] * TICK_DT, field[2] * TICK_DT];
            let delta_omega = [
                angular_accel[0] * TICK_DT,
                angular_accel[1] * TICK_DT,
                angular_accel[2] * TICK_DT,
            ];
            let target_ids: Vec<String> = self
                .dice
                .iter()
                .filter(|(_, die)| self.can_apply_motion(&player_id, die))
                .map(|(id, _)| id.clone())
                .collect();

            for die_id in &target_ids {
                if let Some(die) = self.dice.get_mut(die_id) {
                    // A shake is a throw, so whatever it lands on counts. Only a shake
                    // spins dice; a phone held at an angle just leans on them.
                    if delta_omega != [0.0, 0.0, 0.0] {
                        die.kept_face = None;
                    }
                    if let Some(handle) = die.body_handle {
                        if delta_v != [0.0, 0.0, 0.0] {
                            self.physics.apply_velocity_impulse(handle, delta_v);
                        }
                        if delta_omega != [0.0, 0.0, 0.0] {
                            self.physics.apply_spin_impulse(handle, delta_omega);
                            self.physics.clamp_angular_velocity(
                                handle,
                                MOTION_FIELD_MAX_ANGULAR_SPEED,
                            );
                        }
                    }
                }
            }

            if !target_ids.is_empty() {
                self.is_simulating = true;
            }
        }
    }

    /// Full when occupied seats (connected players **and** seats held during the
    /// reconnect grace window) reach the cap. Held seats count so a briefly
    /// dropped player can reclaim their place.
    #[must_use]
    pub fn is_full(&self) -> bool {
        self.players.len() >= self.player_cap()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.players.is_empty()
    }

    #[must_use]
    pub fn is_idle_expired(&self) -> bool {
        self.is_empty()
            && self.last_activity.elapsed().as_secs() > IDLE_TIMEOUT_SECS
    }

    pub fn touch(&mut self) {
        self.last_activity = Instant::now();
    }

    /// Add a player to the room. Returns error if room is full or name too long.
    ///
    /// # Errors
    ///
    /// Returns `Err(RoomError::RoomFull)` if the room is full, or `Err(RoomError::InvalidName)` if the name is invalid.
    pub fn add_player(&mut self, mut player: Player) -> Result<(), RoomError> {
        if self.is_full() {
            return Err(RoomError::RoomFull);
        }
        if player.display_name.is_empty() || player.display_name.len() > 20 {
            return Err(RoomError::InvalidName);
        }
        player.join_order = self.next_join_seq;
        self.next_join_seq += 1;
        // The first player to join is the room creator and becomes host.
        if self.host_id.is_none() {
            self.host_id = Some(player.id.clone());
        }
        self.touch();
        self.players.insert(player.id.clone(), player);
        Ok(())
    }

    /// Remove a player and all their dice. Returns the removed dice IDs.
    ///
    /// If the removed player was the host, host is transferred to the oldest
    /// remaining player (lowest `join_order`), or set to `None` if the room is
    /// now empty. Inspect `host_id` before and after to detect a transfer.
    pub fn remove_player(&mut self, player_id: &str) -> Vec<String> {
        self.players.remove(player_id);
        self.let_go(player_id);
        let removed_dice_ids: Vec<String> = self.dice.iter()
            .filter(|(_, d)| d.owner_id == player_id)
            .map(|(id, _)| id.clone())
            .collect();
        for id in &removed_dice_ids {
            if let Some(die) = self.dice.remove(id) {
                if let Some(handle) = die.body_handle {
                    self.physics.remove_body(handle);
                }
            }
        }
        // Transfer host if the departing player held it.
        if self.host_id.as_deref() == Some(player_id) {
            self.host_id = self.oldest_connected_player_id()
                .or_else(|| self.oldest_player_id());
        }
        self.touch();
        removed_dice_ids
    }

    /// Drop every die this player is holding, theirs or not. Nobody is left to send
    /// `drag_end`, and a die held forever blocks rolls, drags and resizes.
    fn let_go(&mut self, player_id: &str) {
        for die in self.dice.values_mut() {
            if die.drag_state.as_ref().is_some_and(|drag| drag.dragger_id == player_id) {
                die.drag_state = None;
                die.resume_rolling();
                self.is_simulating = true;
            }
        }
    }

    /// Remove another player immediately. The host role is checked in core so
    /// native and WASM hosts cannot drift on authorization.
    pub fn remove_player_by_host(
        &mut self,
        requester_id: &str,
        target_id: &str,
    ) -> Result<Vec<String>, RoomError> {
        if !self.is_host(requester_id) {
            return Err(RoomError::NotHost);
        }
        if requester_id == target_id {
            return Err(RoomError::CannotRemoveSelf);
        }
        if !self.players.contains_key(target_id) {
            return Err(RoomError::PlayerNotFound);
        }
        Ok(self.remove_player(target_id))
    }

    /// Returns the id of the oldest remaining player (lowest `join_order`), or
    /// `None` if the room is empty.
    fn oldest_player_id(&self) -> Option<String> {
        self.players.values()
            .min_by_key(|p| p.join_order)
            .map(|p| p.id.clone())
    }

    /// Returns the id of the oldest **currently-connected** player (lowest
    /// `join_order`), or `None` if every remaining player is disconnected.
    fn oldest_connected_player_id(&self) -> Option<String> {
        self.players.values()
            .filter(|p| p.connected)
            .min_by_key(|p| p.join_order)
            .map(|p| p.id.clone())
    }

    /// Join the room, either reclaiming a held seat (graceful rejoin) or seating
    /// a brand-new player.
    ///
    /// When `reconnect_token` matches a disconnected player still within the
    /// grace window, that seat is reclaimed: the connection is re-bound and the
    /// player keeps their id, name, color, dice, and host status. Otherwise a
    /// new player is seated (subject to the player cap). The returned
    /// [`JoinResult::player_id`] is the id the caller MUST use for the rest of
    /// the connection.
    ///
    /// # Errors
    ///
    /// Returns `Err(RoomError::InvalidName)` for an out-of-range name, or
    /// `Err(RoomError::RoomFull)` when a fresh seat would exceed the cap.
    pub fn join(
        &mut self,
        candidate_id: String,
        display_name: String,
        color: String,
        sender: impl MessageSink + 'static,
        reconnect_token: Option<&str>,
        user_id: Option<String>,
    ) -> Result<JoinResult, RoomError> {
        // Graceful rejoin: reclaim a held seat matching the token.
        if let Some(token) = reconnect_token.filter(|t| !t.is_empty()) {
            if let Some(existing_id) = self.players.values()
                .find(|p| !p.connected && p.reconnect_token == token)
                .map(|p| p.id.clone())
            {
                let player = self.players.get_mut(&existing_id)
                    .expect("player exists: id was just read from self.players");
                // The reconnect token is a bearer secret, but authenticated
                // seats require both factors: the bearer and the same user.
                // Guest seats remain bearer-only by design.
                if player.user_id.is_some() && player.user_id != user_id {
                    return Err(RoomError::ReconnectUnauthorized);
                }
                player.sender = Box::new(sender);
                player.connected = true;
                player.disconnected_at = None;
                // A guest seat may become authenticated on a valid reclaim;
                // an authenticated seat can never be downgraded or switched.
                if player.user_id.is_none() {
                    player.user_id = user_id;
                }
                self.touch();
                return Ok(JoinResult { player_id: existing_id, reconnected: true });
            }
        }

        // Fresh seat — validate and enforce the cap.
        if display_name.is_empty() || display_name.len() > 20 {
            return Err(RoomError::InvalidName);
        }
        if self.is_full() {
            return Err(RoomError::RoomFull);
        }
        let mut player = Player::new(candidate_id.clone(), display_name, color, sender);
        player.join_order = self.next_join_seq;
        self.next_join_seq += 1;
        player.reconnect_token = reconnect_token.unwrap_or_default().to_string();
        player.user_id = user_id;
        player.connected = true;
        if self.host_id.is_none() {
            self.host_id = Some(candidate_id.clone());
        }
        self.touch();
        self.players.insert(candidate_id.clone(), player);
        Ok(JoinResult { player_id: candidate_id, reconnected: false })
    }

    /// Mark a player as disconnected, holding their seat and dice for the
    /// reconnect grace window instead of removing them.
    ///
    /// If the disconnecting player was the host and at least one other player is
    /// still connected, host transfers to the oldest connected player so the
    /// room stays controllable. If nobody else is connected, the seat keeps the
    /// host flag so the player reclaims it on rejoin.
    pub fn mark_disconnected(&mut self, player_id: &str) -> DisconnectOutcome {
        let previous_host = self.host_id.clone();
        if let Some(player) = self.players.get_mut(player_id) {
            player.connected = false;
            player.disconnected_at = Some(Instant::now());
        }
        self.let_go(player_id);
        if self.host_id.as_deref() == Some(player_id) {
            if let Some(new_host) = self.oldest_connected_player_id() {
                self.host_id = Some(new_host);
            }
            // else: no connected player to hand off to — keep host on the
            // disconnected seat so it is reclaimed on rejoin.
        }
        self.touch();
        let new_host = self.host_id.clone();
        DisconnectOutcome {
            new_host: if new_host == previous_host { None } else { new_host },
        }
    }

    /// Remove players whose reconnect grace window has elapsed, freeing their
    /// seats and dice. Returns the removed players/dice and any host transfer
    /// the removals triggered so the caller can broadcast the changes.
    ///
    /// Does not `touch()` — a room emptied by grace expiry should remain
    /// eligible for idle cleanup based on its genuine last activity.
    pub fn expire_grace_players(&mut self, grace: Duration) -> GraceExpiry {
        let previous_host = self.host_id.clone();
        let expired: Vec<String> = self.players.values()
            .filter(|p| !p.connected
                && p.disconnected_at.is_some_and(|t| t.elapsed() >= grace))
            .map(|p| p.id.clone())
            .collect();

        if expired.is_empty() {
            return GraceExpiry::default();
        }

        let mut removed_dice = Vec::new();
        for pid in &expired {
            let dice_ids: Vec<String> = self.dice.iter()
                .filter(|(_, d)| d.owner_id == *pid)
                .map(|(id, _)| id.clone())
                .collect();
            for id in &dice_ids {
                if let Some(die) = self.dice.remove(id) {
                    if let Some(handle) = die.body_handle {
                        self.physics.remove_body(handle);
                    }
                }
            }
            removed_dice.extend(dice_ids);
            self.players.remove(pid);
        }

        // Transfer host if the expired set held it. Prefer an oldest connected
        // player; fall back to the oldest remaining (still-in-grace) seat.
        let mut new_host = None;
        if let Some(prev) = previous_host.as_deref() {
            if expired.iter().any(|id| id == prev) {
                self.host_id = self.oldest_connected_player_id()
                    .or_else(|| self.oldest_player_id());
                if self.host_id != previous_host {
                    new_host = self.host_id.clone();
                }
            }
        }

        GraceExpiry { removed_players: expired, removed_dice, new_host }
    }

    /// Replace room settings. Only the current host may mutate settings.
    ///
    /// # Errors
    ///
    /// Returns `Err(RoomError::NotHost)` if `player_id` is not the host; room
    /// state is left unchanged in that case.
    pub fn update_settings(&mut self, player_id: &str, settings: RoomSettings) -> Result<(), RoomError> {
        if !self.is_host(player_id) {
            return Err(RoomError::NotHost);
        }
        self.settings = settings;
        self.touch();
        Ok(())
    }

    /// Host-only: resize the shared arena to `aspect` (Shared-ADR-009).
    ///
    /// The arena footprint becomes [`ArenaBounds::from_aspect_and_area`], or without an
    /// `area` [`ArenaBounds::from_aspect`] (standard area,
    /// clamped). The walls are rebuilt in place so every existing die survives; any
    /// die now outside the new (possibly smaller) arena is moved back inside
    /// **keeping its orientation**, so a resize never re-rolls a settled face. Dice
    /// already inside do not move. If any die moved, the room is marked simulating so
    /// the moved dice re-settle and their new positions reach clients.
    ///
    /// Returns the new [`EngineConfig`] for the caller to broadcast to all players, or
    /// `None` while dice are in play. Moving the walls or the dice mid-throw would
    /// change the odds, so [`Room::physics_tick`] resizes and broadcasts once they stop.
    ///
    /// # Errors
    ///
    /// Returns `Err(RoomError::NotHost)` if `player_id` is not the host; the arena is
    /// left unchanged in that case.
    pub fn set_arena(&mut self, player_id: &str, aspect: f32, area: Option<f32>) -> Result<Option<crate::config::EngineConfig>, RoomError> {
        if !self.is_host(player_id) {
            return Err(RoomError::NotHost);
        }
        let bounds = match area {
            Some(area) => ArenaBounds::from_aspect_and_area(aspect, area),
            None => ArenaBounds::from_aspect(aspect),
        };
        self.touch();
        if self.dice_in_play() {
            self.waiting_arena = Some(bounds);
            return Ok(None);
        }
        Ok(Some(self.resize(bounds)))
    }

    /// Whether any die is being thrown or dragged. A die that only settles back after a
    /// resize or a carry has a kept result and does not count.
    fn dice_in_play(&self) -> bool {
        self.dice.values().any(|die| die.drag_state.is_some() || (die.is_rolling && die.kept_face.is_none()))
    }

    fn resize(&mut self, bounds: ArenaBounds) -> crate::config::EngineConfig {
        self.waiting_arena = None;
        self.physics.rebuild_arena(bounds);
        self.bounds = bounds;

        // Pull any die now genuinely past the new walls back inside, preserving its
        // orientation. The clearance is the drag/collision margin (not the larger
        // spawn fan-out inset), so a die merely resting near a wall — including when
        // that axis GREW — is left where it is. `clamp_position_within` returns its
        // input unchanged when inside, so an equality test detects a real move.
        let outside: HashSet<String> = self.dice.values()
            .filter(|die| clamp_position_within(die.position, &self.bounds, DRAG_WALL_MARGIN) != die.position)
            .map(|die| die.id.clone())
            .collect();
        // Moved dice can fall, or knock ones that stayed put. Nobody rolled, so every
        // result on the table has to survive that.
        let disturbed = self.is_simulating || !outside.is_empty();
        for die in self.dice.values_mut().filter(|die| !die.is_rolling) {
            die.kept_face = if disturbed { die.face_value } else { None };
        }
        self.give_own_spots(&outside);
        crate::config::EngineConfig::for_arena(&self.bounds)
    }

    fn overlaps_resting_die(&self, id: &str) -> bool {
        let dice = self.resting_dice();
        let Some(die) = dice.iter().find(|die| die.id == id) else { return false };
        dice.iter().any(|other| {
            other.id != id && die.is_over(other) && die.min[1] < other.max[1] - 0.05 && other.min[1] < die.max[1] - 0.05
        })
    }

    /// Every die lying still, in a stable order.
    fn resting_dice(&self) -> Vec<RestingDie> {
        let mut dice: Vec<RestingDie> = self.dice.values()
            .filter(|die| die.drag_state.is_none())
            .filter_map(|die| {
                let handle = die.body_handle?;
                if die.is_rolling && die.kept_face.is_none() && !self.physics.is_on_floor(handle) {
                    return None;
                }
                let at = self.physics.get_position(handle)?;
                let (min, max) = self.physics.body_box(handle)?;
                Some(RestingDie { id: die.id.clone(), handle, at, min, max })
            })
            .collect();
        dice.sort_by(|a, b| a.id.cmp(&b.id));
        dice
    }

    /// Move resting dice to the nearest free floor inside the walls, turned exactly
    /// as they are, so they do not land on top of each other and tumble. A small
    /// table can be too full for that. The rest then drop onto the others, and
    /// `kept_face` brings back their results.
    fn give_own_spots(&mut self, moving: &HashSet<String>) {
        if moving.is_empty() {
            return;
        }
        let (mut moved, taken): (Vec<_>, Vec<_>) = self.resting_dice().into_iter().partition(|die| moving.contains(&die.id));
        let taken: Vec<_> = taken.iter().map(|die| die.floor_at(die.at[0], die.at[2])).collect();
        // Those nearest the new walls go first, so they move least.
        let outside = |die: &RestingDie| (die.at[0].abs() - self.bounds.half_x).max(die.at[2].abs() - self.bounds.half_z);
        moved.sort_by(|a, b| outside(a).total_cmp(&outside(b)));
        let spots = find_spots(&moved, taken, &self.bounds);
        let mut dropped = 0;
        for (die, spot) in moved.iter().zip(spots) {
            let position = if let Some([x, z]) = spot {
                [x, die.at[1] - die.min[1], z]
            } else {
                dropped += 1;
                generate_spawn_position(dropped - 1, &self.bounds)
            };
            self.physics.move_body_keep_rotation(die.handle, position);
            if let Some(entry) = self.dice.get_mut(&die.id) {
                entry.position = position;
                // Without this the die is left out of `build_physics_snapshot` and
                // clients never see it move.
                entry.resume_rolling();
            }
        }
        self.is_simulating = true;
    }

    /// Remove specific dice. Returns IDs that were actually removed.
    ///
    /// Dice belonging to an unfinished explicit roll are dropped from that
    /// roll's pending set rather than cancelling it, so the roll still completes
    /// from whatever survived (issue #226). A removal that takes the last
    /// tracked die ends the roll silently.
    pub fn remove_dice(&mut self, player_id: &str, dice_ids: &[String]) -> Vec<String> {
        let mut removed = Vec::new();
        for id in dice_ids {
            if let Some(die) = self.dice.get(id) {
                if die.owner_id == player_id {
                    let die = self.dice.remove(id).expect("die exists: just checked via get()");
                    if let Some(handle) = die.body_handle {
                        self.physics.remove_body(handle);
                    }
                    removed.push(id.clone());
                }
            }
        }
        // Removing dice an unfinished explicit roll captured SHRINKS that roll to
        // its survivors; it does not cancel it (issue #226). Cancelling meant the
        // roll was never announced at all, so a player who tidied one die off the
        // table lost the whole result.
        //
        // Dropping the removed ids from the set is also what keeps the safety
        // property cancellation was there for: dice ids are client-supplied and
        // reusable after removal, so an id left in the set would let a
        // replacement entity spawned under it satisfy a roll it never joined.
        // Out of the set, a reused id is simply not part of this generation.
        let mut survivors_remain = false;
        if let Some(player) = self.players.get_mut(player_id) {
            if let Some(pending) = player.pending_roll.as_mut() {
                let before = pending.dice_ids.len();
                pending.dice_ids.retain(|id| !removed.contains(id));
                let shrunk = pending.dice_ids.len() != before;
                if pending.dice_ids.is_empty() {
                    // The removal swept the whole roll away. That is a deliberate
                    // sweep, not a result: the roll ends silently, with no
                    // `RollComplete` — which is exactly what the client records
                    // for it (nothing).
                    player.pending_roll = None;
                } else {
                    survivors_remain = shrunk;
                }
            }
            // Clean up the seat's live dice index after shrinking the roll.
            player.dice_ids.retain(|id| !removed.contains(id));
        }
        // Ask the host for a tick, because a shrunk roll whose survivors have
        // ALL already settled is completable right now.
        //
        // Today the loop is certain to be running anyway — an unfinished roll
        // always has a rolling or dragged die in it, and `physics_tick` keeps
        // the loop alive for exactly those. But that is a liveness invariant of
        // the tick, not a promise this function makes, and the completion must
        // not quietly depend on it. Waking routes the completion through the one
        // existing drain (`take_completed_rolls` → broadcast + roll reporting)
        // rather than growing a second emission path per target. It costs one
        // idle tick, which then releases the loop again.
        if survivors_remain {
            self.is_simulating = true;
        }
        self.touch();
        removed
    }

    /// Broadcast a message to all players in the room
    pub fn broadcast(&self, msg: &ServerMessage) {
        for player in self.players.values() {
            let _ = player.send(msg);
        }
    }

    /// Broadcast a message to all players except one
    pub fn broadcast_except(&self, msg: &ServerMessage, exclude_id: &str) {
        for player in self.players.values() {
            if player.id != exclude_id {
                let _ = player.send(msg);
            }
        }
    }

    /// Spawn dice with physics bodies
    ///
    /// # Errors
    ///
    /// Returns `Err(RoomError::DiceLimit)` if max dice reached, or `Err(RoomError::PlayerNotFound)` if owner unknown.
    pub fn spawn_dice_with_physics<I, E>(&mut self, owner_id: &str, entries: I) -> Result<Vec<DiceState>, RoomError>
    where
        I: IntoIterator<Item = E>,
        E: Into<DiceSpawnRequest>,
    {
        let entries: Vec<DiceSpawnRequest> = entries.into_iter().map(Into::into).collect();
        if self.dice.len() + entries.len() > MAX_DICE {
            return Err(RoomError::DiceLimit);
        }
        if !self.players.contains_key(owner_id) {
            return Err(RoomError::PlayerNotFound);
        }
        self.validate_spawn_entries(owner_id, &entries)?;

        // Fan successive dice across lanes/rows so a batch (e.g. a saved roll)
        // never spawns every die inside one collider. `n` is the die's index
        // across the whole room: existing dice count + its position in the batch.
        let spawn_index_base = self.dice.len();
        let mut spawned = Vec::new();
        for (batch_index, entry) in entries.into_iter().enumerate() {
            // Carried dice (Shared-ADR-005) arrive with an explicit resting
            // position; everything else uses the deterministic drop grid.
            let position = match entry.position {
                Some(p) => clamp_spawn_position(p, &self.bounds),
                None => generate_spawn_position(spawn_index_base + batch_index, &self.bounds),
            };
            let material = entry.presentation.as_ref().and_then(|p| p.material.as_deref());
            let body_handle = create_dice_body_with_material(entry.dice_type, position, &mut self.physics, material);
            // A carried die also brings its exact resting orientation: overwrite the
            // random spawn rotation so it reproduces the same face. Velocity is left
            // at the body default (zero), so a die placed at rest stays put and the
            // normal settle detector reports its face within REST_DURATION_MS.
            if let Some(rot) = entry.rotation {
                self.physics.set_rotation(body_handle, rot);
            }
            let rotation = self.physics.get_rotation(body_handle).unwrap_or([0.0, 0.0, 0.0, 1.0]);

            let die = ServerDie {
                id: entry.id.clone(),
                owner_id: owner_id.to_string(),
                dice_type: entry.dice_type,
                presentation: entry.presentation.clone(),
                position,
                rotation,
                // A freshly spawned die drops from SPAWN_HEIGHT and must fall +
                // settle immediately, so it starts "rolling" (active). Without this
                // the room reports is_simulating = false and the worker skips ticks,
                // leaving the die frozen mid-air until some other interaction wakes
                // the loop.
                is_rolling: true,
                face_value: None,
                body_handle: Some(body_handle),
                rest_start_tick: None,
                drag_state: None,
                last_snapshot_position: position,
                settled_rotation: None,
                kept_face: entry.rotation.map(|rotation| detect_face_value(rotation, entry.dice_type)),
            };
            spawned.push(DiceState {
                id: entry.id.clone(),
                owner_id: owner_id.to_string(),
                dice_type: entry.dice_type,
                position,
                rotation,
                presentation: entry.presentation,
            });
            if let Some(player) = self.players.get_mut(owner_id) {
                player.dice_ids.push(entry.id.clone());
            }
            let carried = entry.position.is_some() && entry.rotation.is_some();
            self.dice.insert(entry.id.clone(), die);
            // A carried die shows a result already. If the new table is smaller, its
            // place may be taken by one carried in before it.
            if carried && self.overlaps_resting_die(&entry.id) {
                self.give_own_spots(&HashSet::from([entry.id.clone()]));
                if let (Some(state), Some(die)) = (spawned.last_mut(), self.dice.get(&entry.id)) {
                    state.position = die.position;
                }
            }
        }

        // Newly spawned dice are falling; wake the sim loop so they drop and settle
        // right away (mirrors the roll path).
        if !spawned.is_empty() {
            self.is_simulating = true;
        }

        self.touch();
        Ok(spawned)
    }

    fn validate_spawn_entries(&self, owner_id: &str, entries: &[DiceSpawnRequest]) -> Result<(), RoomError> {
        if entries.iter().any(|entry| !is_valid_dice_id(&entry.id)) {
            return Err(RoomError::InvalidDiceId);
        }

        let mut request_ids = HashSet::new();
        let mut request_inventory_die_ids = HashSet::new();

        for entry in entries {
            if !request_ids.insert(entry.id.as_str()) || self.dice.contains_key(&entry.id) {
                return Err(RoomError::DuplicateDiceId);
            }

            let Some(inventory_die_id) = entry.presentation.as_ref()
                .and_then(|presentation| presentation.inventory_die_id.as_deref())
            else {
                continue;
            };

            if !request_inventory_die_ids.insert(inventory_die_id)
                || self.dice.values().any(|die| {
                    die.owner_id == owner_id
                        && die.presentation.as_ref()
                            .and_then(|presentation| presentation.inventory_die_id.as_deref())
                            == Some(inventory_die_id)
                })
            {
                return Err(RoomError::DuplicateInventoryDie);
            }
        }

        Ok(())
    }

    /// Apply roll impulse to all of a player's dice and start one explicit-roll
    /// lifecycle. A second accepted command supersedes any unfinished attempt.
    ///
    /// `saved_roll_name` is optional client display metadata (#244), sanitized
    /// and capped here so nothing unbounded can be stored. It changes nothing
    /// about the roll itself: the same dice launch with the same impulse and
    /// the same total whether it is present, absent, or hostile.
    pub fn roll_player_dice(
        &mut self,
        player_id: &str,
        saved_roll_name: Option<&str>,
    ) -> Option<StartedRoll> {
        let mut dice_ids: Vec<String> = self.dice.iter()
            .filter(|(_, d)| d.owner_id == player_id)
            .map(|(id, _)| id.clone())
            .collect();
        dice_ids.sort();

        if dice_ids.is_empty() {
            return None;
        }

        for dice_id in &dice_ids {
            if let Some(die) = self.dice.get_mut(dice_id) {
                if let Some(handle) = die.body_handle {
                    let impulse = generate_roll_impulse();
                    let spin = generate_roll_spin();
                    // Roll impulse is a target Δv (U/s) and spin a target Δω (rad/s);
                    // apply both mass/inertia-scaled so every die type — not just the
                    // calibrated d6 — launches and tumbles at the same rate.
                    self.physics.apply_velocity_impulse(handle, [impulse.x, impulse.y, impulse.z]);
                    self.physics.apply_spin_impulse(handle, [spin.x, spin.y, spin.z]);
                    die.is_rolling = true;
                    die.face_value = None;
                    die.rest_start_tick = None;
                    die.settled_rotation = None;
                    die.kept_face = None;
                }
            }
        }

        self.is_simulating = true;
        self.touch();

        let player = self.players.get_mut(player_id)?;
        player.roll_generation = player
            .roll_generation
            .checked_add(1)
            .expect("explicit roll generation cannot overflow in one room seat");
        let generation = player.roll_generation;
        player.pending_roll = Some(PendingRoll {
            generation,
            user_id: player.user_id.clone(),
            dice_ids: dice_ids.clone(),
            saved_roll_name: sanitize_saved_roll_name(saved_roll_name),
        });

        Some(StartedRoll {
            generation,
            dice_ids,
        })
    }

    /// Step physics and check for settled dice.
    /// Returns `(snapshot, newly_settled_dice, knocked_dice)`. This is an ~20-line
    /// orchestrator; each phase is handled by a dedicated private helper.
    ///
    /// `knocked_dice` is a list of `(dice_id, impact_speed)` for already-settled dice
    /// that were bumped back into motion this tick (e.g. by another player's throw).
    pub fn physics_tick(&mut self) -> PhysicsTickResult {
        // A tick after the dice stopped, so their rolls are already complete.
        if let Some(bounds) = self.waiting_arena.filter(|_| !self.dice_in_play()) {
            let config = self.resize(bounds);
            self.broadcast(&ServerMessage::ArenaChanged { config });
        }

        // 0. Integrate each player's device-motion field into their own dice
        //    (before stepping physics), like drag forces (Shared-ADR-010).
        self.apply_motion_forces();

        // 1. Apply drag forces to dice being dragged (before stepping physics)
        self.apply_drag_forces();

        // 2. Step physics
        self.physics.step();
        self.tick_count += 1;

        // 3. Clamp dice velocity (matching client MAX_DICE_VELOCITY)
        self.clamp_velocities();

        // 4. Recover any dice that escaped the arena despite colliders/velocity caps
        self.reset_escaped_dice();

        // 5. Update cached positions/rotations from physics
        for die in self.dice.values_mut() {
            if let Some(handle) = die.body_handle {
                if let Some(pos) = self.physics.get_position(handle) {
                    die.position = pos;
                }
                if let Some(rot) = self.physics.get_rotation(handle) {
                    die.rotation = rot;
                }
            }
        }

        // 6. Re-wake settled dice that were knocked back into motion (cross-player hits).
        //    Must run before check_settled_dice so a knocked die re-enters the settle
        //    pipeline and rebroadcasts an authoritative `die_settled`.
        let knocked = self.wake_knocked_dice();

        // 7. Build snapshot (snapshots sent every tick at 60Hz)
        let snapshot = self.build_physics_snapshot();

        // 8. Check for newly settled dice
        let newly_settled = self.check_settled_dice();

        // A fresh non-zero field must keep the 60 Hz loop alive even while every
        // targeted die remains below the knock thresholds. Otherwise persistent
        // tilt degrades to one impulse per incoming sensor message.
        let any_active_die = self.dice.values().any(|d| d.is_rolling || d.drag_state.is_some());
        self.is_simulating = any_active_die || self.waiting_arena.is_some() || self.has_active_motion_field(Instant::now());

        (snapshot, newly_settled, knocked)
    }

    /// Re-wake already-settled dice that a collision has bumped back into motion.
    ///
    /// A settled die (`is_rolling == false`, `face_value.is_some()`, not being dragged)
    /// whose body now exceeds the knock-wake velocity thresholds is cleared back to a
    /// rolling state so `check_settled_dice` re-detects and rebroadcasts its face once it
    /// comes to rest again. Ensures no stale settled value persists after a knock.
    ///
    /// Returns `(dice_id, impact_speed)` for each die re-woken this tick, where
    /// `impact_speed` is the die's linear speed at the moment of the knock — used by the
    /// simulation loop to size collision haptics/SFX on the client.
    fn wake_knocked_dice(&mut self) -> Vec<(String, f32)> {
        let knocked: Vec<(String, f32)> = self.dice.iter()
            .filter_map(|(id, die)| {
                // Only settled, non-dragged dice can be "knocked" back into motion.
                if die.is_rolling || die.drag_state.is_some() || die.face_value.is_none() {
                    return None;
                }
                let handle = die.body_handle?;
                // A knock is either a fast bump (velocity thresholds) OR a
                // quasi-static tip: a slowly-shoved settled die that rotated past
                // SETTLED_ORIENTATION_KNOCK_ANGLE from its settle orientation has
                // changed face below the speed thresholds and must re-detect (FIX 5).
                let knocked_by_speed = self.physics.is_knocked(handle);
                let knocked_by_tip = die.settled_rotation.is_some_and(|settled| {
                    quat_angle(settled, die.rotation) > SETTLED_ORIENTATION_KNOCK_ANGLE
                });
                (knocked_by_speed || knocked_by_tip)
                    .then(|| (id.clone(), self.physics.get_linear_speed(handle)))
            })
            .collect();

        for (id, _) in &knocked {
            if let Some(die) = self.dice.get_mut(id) {
                die.is_rolling = true;
                die.face_value = None;
                die.rest_start_tick = None;
                die.settled_rotation = None;
            }
        }

        // A knocked die is active again — keep the simulation loop alive so it re-settles.
        if !knocked.is_empty() {
            self.is_simulating = true;
        }

        knocked
    }

    /// Apply drag forces to all dice currently being dragged.
    /// Sets linear velocity toward the drag target and applies rotational torque.
    fn apply_drag_forces(&mut self) {
        let dragged_ids: Vec<String> = self.dice.iter()
            .filter(|(_, d)| d.drag_state.is_some() && d.body_handle.is_some())
            .map(|(id, _)| id.clone())
            .collect();

        for die_id in &dragged_ids {
            let die = &self.dice[die_id];
            let handle = die.body_handle.expect("body_handle is Some: filter on dragged_ids requires body_handle.is_some()");
            let drag = die.drag_state.as_ref().expect("drag_state is Some: filter on dragged_ids requires drag_state.is_some()");
            let target = drag.target_position;

            // Read current position via the PhysicsWorld API
            let current = match self.physics.get_position(handle) {
                Some(pos) => pos,
                None => {
                    warn!("Drag force: missing physics body for die {die_id}, skipping");
                    continue;
                }
            };

            // Displacement to target
            let dx = target[0] - current[0];
            let dy = target[1] - current[1];
            let dz = target[2] - current[2];
            let distance = (dx * dx + dy * dy + dz * dz).sqrt();

            // Speed multiplier with distance boost (matching client)
            let speed_mult = if distance > DRAG_DISTANCE_THRESHOLD {
                let factor = ((distance - DRAG_DISTANCE_THRESHOLD) / DRAG_DISTANCE_THRESHOLD).min(1.0);
                DRAG_FOLLOW_SPEED + DRAG_DISTANCE_BOOST * factor
            } else {
                DRAG_FOLLOW_SPEED
            };

            // The chase velocity we command this tick (die follows the cursor).
            let vx = dx * speed_mult;
            let vy = dy * speed_mult;
            let vz = dz * speed_mult;
            self.physics.set_linear_velocity(handle, [vx, vy, vz]);

            // Steer angular velocity toward a rolling target (up × horizontal-vel)
            // = (vz, 0, -vx) · DRAG_ROLL_FACTOR, approached by DRAG_ANGULAR_RESPONSE
            // each tick. See those consts.
            let target_omega = [
                vz * DRAG_ROLL_FACTOR,
                0.0,
                -vx * DRAG_ROLL_FACTOR,
            ];
            let current_omega = self.physics.get_angular_velocity(handle).unwrap_or([0.0; 3]);
            let new_omega = [
                current_omega[0] + (target_omega[0] - current_omega[0]) * DRAG_ANGULAR_RESPONSE,
                current_omega[1] + (target_omega[1] - current_omega[1]) * DRAG_ANGULAR_RESPONSE,
                current_omega[2] + (target_omega[2] - current_omega[2]) * DRAG_ANGULAR_RESPONSE,
            ];
            self.physics.set_angular_velocity(handle, new_omega);
        }
    }

    /// Clamp all dice linear velocities to `MAX_DICE_VELOCITY`.
    fn clamp_velocities(&mut self) {
        for die in self.dice.values() {
            if let Some(handle) = die.body_handle {
                self.physics.clamp_velocity(handle, MAX_DICE_VELOCITY);
            }
        }
    }

    /// Reset dice that tunnel far outside the arena back above the table.
    fn reset_escaped_dice(&mut self) {
        let escaped_ids: Vec<String> = self.dice.iter()
            .filter_map(|(id, die)| {
                let handle = die.body_handle?;
                let position = self.physics.get_position(handle)?;
                is_outside_escape_bounds(position, &self.bounds).then(|| id.clone())
            })
            .collect();

        // Recovered dice re-drop from spawn height, fanned out (offset by the
        // current dice count) so several simultaneous escapees don't stack.
        let dice_count = self.dice.len();
        for (offset, die_id) in escaped_ids.into_iter().enumerate() {
            let reset_position = generate_spawn_position(dice_count + offset, &self.bounds);
            if let Some(die) = self.dice.get_mut(&die_id) {
                let Some(handle) = die.body_handle else { continue };
                self.physics.reset_body_to_position(handle, reset_position);
                die.position = reset_position;
                die.rotation = [0.0, 0.0, 0.0, 1.0];
                die.face_value = None;
                die.rest_start_tick = None;
                die.drag_state = None;
                die.is_rolling = true;
                die.settled_rotation = None;
                warn!("Reset escaped die {die_id} back into room {}", self.id);
            }
        }
    }

    /// Build a `PhysicsSnapshot` message for this tick.
    ///
    /// Includes dice that are rolling, being dragged, or have moved more than ~1 mm
    /// (0.0625 U) since the last snapshot. Updates `last_snapshot_position` for all
    /// included dice. Returns `None` if no dice qualify for the snapshot.
    fn build_physics_snapshot(&mut self) -> Option<ServerMessage> {
        // ~1 mm real movement threshold (0.0625 U at U = 16 mm) for snapshot
        // filtering. At g = 613 the prior 0.01 U (= 0.16 mm) re-entered settled dice
        // on solver micro-drift; 1 mm real preserves the original "1 cm" intent.
        const POSITION_DELTA_THRESHOLD: f32 = 0.0625;

        let dice_snapshots: Vec<DiceSnapshot> = self.dice.values()
            .filter(|d| {
                d.is_rolling || d.drag_state.is_some() || {
                    let dx = d.position[0] - d.last_snapshot_position[0];
                    let dy = d.position[1] - d.last_snapshot_position[1];
                    let dz = d.position[2] - d.last_snapshot_position[2];
                    (dx * dx + dy * dy + dz * dz) > POSITION_DELTA_THRESHOLD * POSITION_DELTA_THRESHOLD
                }
            })
            .map(|d| DiceSnapshot {
                id: d.id.clone(),
                position: d.position,
                rotation: d.rotation,
            })
            .collect();

        if dice_snapshots.is_empty() {
            return None;
        }

        // Update last_snapshot_position for included dice
        let included_ids: Vec<String> = dice_snapshots.iter().map(|s| s.id.clone()).collect();
        for id in &included_ids {
            if let Some(die) = self.dice.get_mut(id) {
                die.last_snapshot_position = die.position;
            }
        }

        Some(ServerMessage::PhysicsSnapshot {
            tick: self.tick_count,
            dice: dice_snapshots,
        })
    }

    /// Check for newly settled dice (rolling dice at rest for `REST_DURATION_MS`).
    ///
    /// Updates `is_rolling`, `face_value`, and `rest_start_tick` in place.
    /// Returns a vec of `(dice_id, face_value)` for each die that settled this tick.
    ///
    /// # Panics
    ///
    /// Panics if a die disappears from `self.dice` between key collection and mutation
    /// (invariant violation — dice are only removed via `remove_player`/`remove_dice`).
    fn check_settled_dice(&mut self) -> Vec<(String, u32)> {
        // ~30 ticks; truncation and sign loss are expected here (REST_DURATION_MS > 0)
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss, clippy::cast_precision_loss)]
        let rest_ticks = (REST_DURATION_MS as f64 / (1000.0 / 60.0)) as u64;
        let mut newly_settled = Vec::new();

        let dice_ids: Vec<String> = self.dice.keys().cloned().collect();
        for dice_id in dice_ids {
            let (is_rolling, handle, rest_start, dice_type, rotation) = {
                let die = &self.dice[&dice_id];
                (die.is_rolling, die.body_handle, die.rest_start_tick, die.dice_type, die.rotation)
            };

            if !is_rolling {
                continue;
            }

            if let Some(handle) = handle {
                if self.physics.is_at_rest(handle) {
                    let die = self.dice.get_mut(&dice_id).expect("die exists: dice_id was collected from self.dice.keys()");
                    match rest_start {
                        None => {
                            die.rest_start_tick = Some(self.tick_count);
                        }
                        Some(start) if self.tick_count - start >= rest_ticks => {
                            let mut face_value = detect_face_value(rotation, dice_type);
                            let mut rotation = rotation;
                            if let Some(kept) = die.kept_face.filter(|kept| *kept != face_value) {
                                rotation = turn_to_face(rotation, dice_type, kept);
                                face_value = kept;
                                die.rotation = rotation;
                                self.physics.set_rotation(handle, rotation);
                            }
                            die.is_rolling = false;
                            die.face_value = Some(face_value);
                            // Baseline for the quasi-static tip check (FIX 5): the
                            // orientation this face was read at.
                            die.settled_rotation = Some(rotation);
                            newly_settled.push((dice_id.clone(), face_value));
                            // Freeze the body so it stops micro-drifting under the
                            // resting contact solver (resting-die jitter). Woken
                            // again by contact/drag/motion. `die` (borrows self.dice)
                            // and self.physics are disjoint fields.
                            self.physics.sleep_body(handle);
                        }
                        _ => {}
                    }
                } else {
                    // Reset rest timer if dice starts moving again
                    let die = self.dice.get_mut(&dice_id).expect("die exists: dice_id was collected from self.dice.keys()");
                    die.rest_start_tick = None;
                }
            }
        }

        // Also when the last moving die was taken away instead of settling.
        if self.dice.values().all(|die| !die.is_rolling) {
            for die in self.dice.values_mut() {
                die.kept_face = None;
            }
        }

        newly_settled
    }

    /// Check if a full roll is complete for a player (all their dice settled)
    #[must_use]
    pub fn is_player_roll_complete(&self, player_id: &str) -> bool {
        self.dice.iter()
            .filter(|(_, d)| d.owner_id == player_id)
            .all(|(_, d)| !d.is_rolling)
    }

    /// Get roll results for a player
    ///
    /// # Panics
    ///
    /// Panics if a die's `face_value` is `None` (invariant: only called after settlement).
    #[must_use]
    pub fn get_player_results(&self, player_id: &str) -> (Vec<DieResult>, u32) {
        let results: Vec<DieResult> = self.dice.iter()
            .filter(|(_, d)| d.owner_id == player_id && d.face_value.is_some())
            .map(|(_, d)| DieResult {
                dice_id: d.id.clone(),
                dice_type: d.dice_type,
                face_value: d.face_value.expect("face_value is Some: filter above requires face_value.is_some()"),
                presentation: d.presentation.clone(),
            })
            .collect();
        let total: u32 = results.iter().map(|r| r.face_value).sum();
        (results, total)
    }

    /// Consume every explicit roll whose originally tracked dice have settled.
    ///
    /// Completion is represented by removing `Player::pending_roll`, so later
    /// knocks/re-settles cannot emit another `RollComplete`. Spawn settling and
    /// drag/motion-only activity have no pending explicit command and therefore
    /// cannot manufacture a completion.
    ///
    /// "Originally tracked" is what `remove_dice` narrows: a roll whose dice were
    /// partly removed completes from its survivors, and one whose dice were all
    /// removed has no pending roll left to complete (issue #226).
    pub fn take_completed_rolls(&mut self) -> Vec<CompletedRoll> {
        let ready: Vec<(String, PendingRoll)> = self.players.iter()
            .filter_map(|(player_id, player)| {
                let pending = player.pending_roll.as_ref()?;
                let complete = pending.dice_ids.iter().all(|dice_id| {
                    self.dice.get(dice_id).is_some_and(|die| {
                        die.owner_id == *player_id
                            && !die.is_rolling
                            && die.drag_state.is_none()
                            && die.face_value.is_some()
                    })
                });
                complete.then(|| (player_id.clone(), pending.clone()))
            })
            .collect();

        ready.into_iter()
            .filter_map(|(player_id, pending)| {
                let player = self.players.get_mut(&player_id)?;
                let consumed = player.pending_roll.take()?;
                debug_assert_eq!(consumed, pending);
                let player_name = player.display_name.clone();

                let mut results = pending.dice_ids.iter()
                    .filter_map(|dice_id| self.dice.get(dice_id))
                    .map(|die| DieResult {
                        dice_id: die.id.clone(),
                        dice_type: die.dice_type,
                        face_value: die.face_value
                            .expect("ready roll requires every tracked die to have a face"),
                        presentation: die.presentation.clone(),
                    })
                    .collect::<Vec<_>>();
                results.sort_by(|left, right| left.dice_id.cmp(&right.dice_id));
                let total = results.iter().map(|result| result.face_value).sum();

                // A roll whose dice were all removed (#226) still completes, but
                // has nothing to display — keep it out of the history tail.
                if !results.is_empty() {
                    self.next_roll_seq += 1;
                    self.recent_rolls.push(RecentRoll {
                        sequence: self.next_roll_seq,
                        player_id: player_id.clone(),
                        player_name,
                        saved_roll_name: pending.saved_roll_name.clone(),
                        dice: results
                            .iter()
                            .map(|result| RecentRollDie {
                                dice_type: result.dice_type,
                                face_value: result.face_value,
                            })
                            .collect(),
                        total,
                    });
                    if self.recent_rolls.len() > RECENT_ROLL_HISTORY {
                        self.recent_rolls.remove(0);
                    }
                }

                Some(CompletedRoll {
                    player_id,
                    user_id: pending.user_id,
                    generation: pending.generation,
                    results,
                    total,
                })
            })
            .collect()
    }

    /// Start dragging a die. Only the die's owner — or the delegated roller
    /// (#73), who controls every die on the table — may start a drag.
    ///
    /// # Errors
    ///
    /// Returns `Err` if die not found, player is not the owner, or die is already being dragged.
    ///
    /// # Panics
    ///
    /// Panics if the die is found in the initial check but disappears before mutation.
    pub fn start_drag(
        &mut self,
        player_id: &str,
        die_id: &str,
        grab_offset: [f32; 3],
        world_position: [f32; 3],
    ) -> Result<(), RoomError> {
        // Validate ownership and drag state before mutating
        {
            let die = self.dice.get(die_id).ok_or(RoomError::DieNotFound)?;
            if die.owner_id != player_id && !self.is_roller(player_id) {
                return Err(RoomError::NotOwner);
            }
            if die.drag_state.is_some() {
                return Err(RoomError::AlreadyDragged);
            }
        }

        let die = self.dice.get_mut(die_id).expect("die exists: validated by ok_or(RoomError::DieNotFound) check above");
        die.drag_state = Some(DragState {
            dragger_id: player_id.to_string(),
            grab_offset,
            target_position: world_position,
        });
        // Clear rolling state — dragging takes precedence
        die.is_rolling = false;
        die.face_value = None;
        die.kept_face = None;
        die.rest_start_tick = None;

        self.is_simulating = true;
        self.touch();
        Ok(())
    }

    /// Update drag target position
    ///
    /// # Errors
    ///
    /// Returns `Err` if die not found, player is not the dragger, or die is not being dragged.
    pub fn update_drag(
        &mut self,
        player_id: &str,
        die_id: &str,
        world_position: [f32; 3],
    ) -> Result<(), RoomError> {
        // Clamp the cursor target inside the arena so a dragged die (whose velocity
        // is overwritten each tick, overriding the contact solver) cannot be driven
        // through a wall. Y is left untouched (the hover plane). See DRAG_WALL_MARGIN.
        let max_x = (self.bounds.half_x - DRAG_WALL_MARGIN).max(0.0);
        let max_z = (self.bounds.half_z - DRAG_WALL_MARGIN).max(0.0);
        let clamped = [
            world_position[0].clamp(-max_x, max_x),
            world_position[1],
            world_position[2].clamp(-max_z, max_z),
        ];
        let die = self.dice.get_mut(die_id).ok_or(RoomError::DieNotFound)?;
        match &mut die.drag_state {
            Some(drag) if drag.dragger_id == player_id => {
                drag.target_position = clamped;
                Ok(())
            }
            Some(_) => Err(RoomError::NotDragger),
            None => Err(RoomError::NotDragging),
        }
    }

    /// End drag, optionally apply throw velocity from velocity history
    ///
    /// # Errors
    ///
    /// Returns `Err` if die not found, not being dragged, or player is not the owner.
    pub fn end_drag(
        &mut self,
        player_id: &str,
        die_id: &str,
        velocity_history: &[VelocityHistoryEntry],
    ) -> Result<(), RoomError> {
        let die = self.dice.get_mut(die_id).ok_or(RoomError::DieNotFound)?;
        let drag = die.drag_state.as_ref().ok_or(RoomError::NotDragging)?;
        if drag.dragger_id != player_id {
            return Err(RoomError::NotDragger);
        }

        die.drag_state = None;
        die.is_rolling = true;
        die.face_value = None;
        die.rest_start_tick = None;

        // Calculate and apply throw velocity
        if let Some(handle) = die.body_handle {
            if let Some(throw_vel) = calculate_throw_velocity(velocity_history) {
                self.physics.set_linear_velocity(handle, throw_vel);
                // Dampen angular velocity on release (bleeds off drilling spin).
                self.physics.scale_angular_velocity(handle, DRAG_RELEASE_ANGULAR_DAMPING);
            }
        }

        self.touch();
        Ok(())
    }

    /// Build a full room state snapshot for `recipient_id` (the player it is
    /// sent to). The recipient id is echoed back as `localPlayerId` so the
    /// client can identify itself deterministically, including on rejoin.
    #[must_use]
    pub fn build_room_state(&self, recipient_id: &str) -> ServerMessage {
        ServerMessage::RoomState {
            room_id: self.id.clone(),
            host_id: self.host_id.clone(),
            local_player_id: Some(recipient_id.to_string()),
            players: self.players.values().map(super::player::Player::to_info).collect(),
            dice: self.dice.values().map(|d| DiceState {
                id: d.id.clone(),
                owner_id: d.owner_id.clone(),
                dice_type: d.dice_type,
                position: d.position,
                rotation: d.rotation,
                presentation: d.presentation.clone(),
            }).collect(),
            settings: self.settings.clone(),
            config: crate::config::EngineConfig::for_arena(&self.bounds),
        }
    }
}

fn calculate_throw_velocity(history: &[VelocityHistoryEntry]) -> Option<[f32; 3]> {
    if history.len() < 2 {
        return None;
    }

    // Use last 3 entries
    let start = if history.len() > 3 { history.len() - 3 } else { 0 };
    let recent = &history[start..];

    let mut velocities: Vec<[f32; 3]> = Vec::new();
    for i in 1..recent.len() {
        let dt = (recent[i].time - recent[i - 1].time) / 1000.0; // ms to seconds
        if dt > 0.0 {
            let vx = (recent[i].position[0] - recent[i - 1].position[0]) / dt;
            let vy = (recent[i].position[1] - recent[i - 1].position[1]) / dt;
            let vz = (recent[i].position[2] - recent[i - 1].position[2]) / dt;
            velocities.push([vx, vy, vz]);
        }
    }

    if velocities.is_empty() {
        return None;
    }

    // Average; usize->f32 precision loss is acceptable for averaging a small list
    #[allow(clippy::cast_precision_loss)]
    let n = velocities.len() as f32;
    let mut avg = [0.0f32; 3];
    for v in &velocities {
        avg[0] += v[0] / n;
        avg[1] += v[1] / n;
        avg[2] += v[2] / n;
    }

    let speed = (avg[0] * avg[0] + avg[1] * avg[1] + avg[2] * avg[2]).sqrt();
    if speed < MIN_THROW_SPEED {
        return None;
    }

    // Scale and clamp
    let clamped_speed = (speed * THROW_VELOCITY_SCALE).min(MAX_THROW_SPEED);
    let scale = clamped_speed / speed;
    avg[0] *= scale;
    avg[1] *= scale;
    avg[2] *= scale;

    // Add upward boost
    avg[1] += THROW_UPWARD_BOOST;

    Some(avg)
}

#[cfg(test)]
impl Room {
    /// Check if dice limit is reached (test-only helper)
    #[must_use]
    pub fn is_dice_full(&self) -> bool {
        self.dice.len() >= MAX_DICE
    }

    /// Spawn dice without physics bodies (test-only helper).
    /// Production code uses `spawn_dice_with_physics()` instead.
    ///
    /// # Errors
    ///
    /// Returns `Err(RoomError::DiceLimit)` if max dice reached, or `Err(RoomError::PlayerNotFound)` if owner unknown.
    pub fn spawn_dice<I, E>(&mut self, owner_id: &str, entries: I) -> Result<Vec<DiceState>, RoomError>
    where
        I: IntoIterator<Item = E>,
        E: Into<DiceSpawnRequest>,
    {
        let entries: Vec<DiceSpawnRequest> = entries.into_iter().map(Into::into).collect();
        if self.dice.len() + entries.len() > MAX_DICE {
            return Err(RoomError::DiceLimit);
        }
        if !self.players.contains_key(owner_id) {
            return Err(RoomError::PlayerNotFound);
        }
        self.validate_spawn_entries(owner_id, &entries)?;

        let spawn_index_base = self.dice.len();
        let mut spawned = Vec::new();
        for (batch_index, entry) in entries.into_iter().enumerate() {
            let position = generate_spawn_position(spawn_index_base + batch_index, &self.bounds);
            let rotation = [0.0, 0.0, 0.0, 1.0];
            let die = ServerDie {
                id: entry.id.clone(),
                owner_id: owner_id.to_string(),
                dice_type: entry.dice_type,
                presentation: entry.presentation.clone(),
                position,
                rotation,
                is_rolling: false,
                face_value: None,
                body_handle: None,
                rest_start_tick: None,
                drag_state: None,
                last_snapshot_position: position,
                settled_rotation: None,
                kept_face: None,
            };
            spawned.push(DiceState {
                id: entry.id.clone(),
                owner_id: owner_id.to_string(),
                dice_type: entry.dice_type,
                position,
                rotation,
                presentation: entry.presentation,
            });
            self.dice.insert(entry.id, die);
        }

        if let Some(player) = self.players.get_mut(owner_id) {
            for d in &spawned {
                player.dice_ids.push(d.id.clone());
            }
        }

        self.touch();
        Ok(spawned)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sink::testing as mpsc;

    fn make_player(id: &str, name: &str) -> Player {
        let (tx, _rx) = mpsc::unbounded_channel();
        Player::new(id.to_string(), name.to_string(), "#FFF".to_string(), tx)
    }

    fn make_presentation(inventory_die_id: &str) -> DicePresentationMetadata {
        DicePresentationMetadata {
            inventory_die_id: Some(inventory_die_id.to_string()),
            display_name: Some("Lucky D20".to_string()),
            set_id: Some("starter".to_string()),
            rarity: Some("rare".to_string()),
            base_color: Some("#8b5cf6".to_string()),
            accent_color: Some("#ffffff".to_string()),
            material: Some("plastic".to_string()),
            custom_asset_id: None,
            custom_asset_version_id: None,
            custom_asset_name: None,
            unsupported_reason: None,
            percentile_pair_id: None,
            percentile_role: None,
            basic: None,
        }
    }

    #[test]
    fn test_room_creation() {
        let room = Room::new("test".to_string(), ArenaBounds::default());
        assert_eq!(room.id, "test");
        assert!(room.is_empty());
        assert!(!room.is_full());
        assert_eq!(room.player_count(), 0);
        assert_eq!(room.dice_count(), 0);
    }

    #[test]
    fn default_room_uses_the_fixed_arena_bounds() {
        let room = Room::new("mp".to_string(), ArenaBounds::default());
        assert_eq!(room.bounds, ArenaBounds::default());
    }

    #[test]
    fn room_ships_its_own_bounds_in_room_state_config() {
        // A non-default arena must reach the client verbatim on room_state.config,
        // not the fixed-arena default (Shared-ADR-007: bounds are per-room).
        let bounds = ArenaBounds::from_aspect(1.0); // square, ~6 x 6
        let room = Room::new("solo".to_string(), bounds);
        match room.build_room_state("p1") {
            ServerMessage::RoomState { config, .. } => {
                assert!((config.arena_half_x - bounds.half_x).abs() < f32::EPSILON);
                assert!((config.arena_half_z - bounds.half_z).abs() < f32::EPSILON);
                // A distinctive non-default arena really did override the default.
                assert!(
                    (config.arena_half_x - ArenaBounds::default().half_x).abs() > 0.5,
                    "solo arena should differ from the fixed 9:16 default"
                );
            }
            other => panic!("expected RoomState, got {other:?}"),
        }
    }

    #[test]
    fn test_add_player() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        let player = make_player("p1", "Gandalf");
        assert!(room.add_player(player).is_ok());
        assert_eq!(room.player_count(), 1);
        assert!(!room.is_empty());
    }

    #[test]
    fn test_room_full() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        for i in 0..MAX_PLAYERS {
            let player = make_player(&format!("p{i}"), &format!("Player{i}"));
            assert!(room.add_player(player).is_ok());
        }
        assert!(room.is_full());
        let extra = make_player("extra", "Extra");
        assert_eq!(room.add_player(extra).unwrap_err(), RoomError::RoomFull);
    }

    #[test]
    fn test_invalid_name() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        let player = make_player("p1", "");
        assert_eq!(room.add_player(player).unwrap_err(), RoomError::InvalidName);

        let long_name = "A".repeat(21);
        let player = make_player("p2", &long_name);
        assert_eq!(room.add_player(player).unwrap_err(), RoomError::InvalidName);
    }

    #[test]
    fn test_remove_player_removes_dice() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        let player = make_player("p1", "Gandalf");
        room.add_player(player).unwrap();
        room.spawn_dice("p1", vec![
            ("d1".to_string(), DiceType::D20),
            ("d2".to_string(), DiceType::D6),
        ]).unwrap();
        assert_eq!(room.dice_count(), 2);

        let removed = room.remove_player("p1");
        assert_eq!(removed.len(), 2);
        assert_eq!(room.dice_count(), 0);
        assert!(room.is_empty());
    }

    #[test]
    fn test_spawn_dice() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        let player = make_player("p1", "Gandalf");
        room.add_player(player).unwrap();

        let result = room.spawn_dice("p1", vec![
            ("d1".to_string(), DiceType::D20),
        ]);
        assert!(result.is_ok());
        assert_eq!(room.dice_count(), 1);
    }

    #[test]
    fn dice_id_contract_accepts_runtime_uuid_and_catalog_forms() {
        let valid_ids = [
            "11111111-2222-4333-8444-555555555555",
            "die_11111111-2222-4333-8444-555555555555",
            "die.v1:room-1_player-2",
            "adventurer-starter/d6/common@1-1784343681-abc123",
        ];
        for valid in valid_ids {
            assert!(is_valid_dice_id(valid), "expected valid dice id: {valid}");
        }

        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();
        room.spawn_dice_with_physics(
            "p1",
            valid_ids.map(|id| (id.to_string(), DiceType::D6)),
        ).expect("all supported runtime forms pass the production spawn boundary");
        assert_eq!(room.dice_count(), valid_ids.len());
    }

    #[test]
    fn dice_id_contract_rejects_empty_oversized_and_unsafe_characters() {
        let invalid_ids = [
            String::new(),
            "a".repeat(MAX_DICE_ID_BYTES + 1),
            "-leading-hyphen".to_string(),
            "die with spaces".to_string(),
            "die#fragment".to_string(),
            "die\nforged-log".to_string(),
            "dé".to_string(),
        ];
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();
        for invalid in invalid_ids {
            assert!(!is_valid_dice_id(&invalid), "expected invalid dice id: {invalid:?}");
            let result = room.spawn_dice_with_physics(
                "p1",
                vec![(invalid, DiceType::D6)],
            );
            assert_eq!(result.unwrap_err(), RoomError::InvalidDiceId);
        }
        assert_eq!(room.dice_count(), 0);
        assert!(!room.is_simulating);
    }

    #[test]
    fn invalid_dice_id_batch_fails_before_any_room_or_physics_mutation() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();

        let result = room.spawn_dice_with_physics(
            "p1",
            vec![
                ("valid-first".to_string(), DiceType::D6),
                ("invalid second".to_string(), DiceType::D20),
            ],
        );

        assert_eq!(result.unwrap_err(), RoomError::InvalidDiceId);
        assert_eq!(room.dice_count(), 0, "batch must be all-or-none");
        assert!(room.players["p1"].dice_ids.is_empty());
        assert!(!room.is_simulating, "invalid batch must not wake physics");
    }

    #[test]
    fn test_dice_limit() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        let player = make_player("p1", "Gandalf");
        room.add_player(player).unwrap();

        let many_dice: Vec<(String, DiceType)> = (0..MAX_DICE)
            .map(|i| (format!("d{i}"), DiceType::D6))
            .collect();
        assert!(room.spawn_dice("p1", many_dice).is_ok());
        assert!(room.is_dice_full());

        let one_more = vec![("extra".to_string(), DiceType::D6)];
        assert_eq!(room.spawn_dice("p1", one_more).unwrap_err(), RoomError::DiceLimit);
    }

    #[test]
    fn test_remove_dice_only_own() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        let p1 = make_player("p1", "Gandalf");
        let p2 = make_player("p2", "Frodo");
        room.add_player(p1).unwrap();
        room.add_player(p2).unwrap();
        room.spawn_dice("p1", vec![("d1".to_string(), DiceType::D20)]).unwrap();
        room.spawn_dice("p2", vec![("d2".to_string(), DiceType::D6)]).unwrap();

        // p2 tries to remove p1's die — should fail silently
        let removed = room.remove_dice("p2", &["d1".to_string()]);
        assert!(removed.is_empty());
        assert_eq!(room.dice_count(), 2);

        // p1 removes own die — should succeed
        let removed = room.remove_dice("p1", &["d1".to_string()]);
        assert_eq!(removed.len(), 1);
        assert_eq!(room.dice_count(), 1);
    }

    #[test]
    fn test_broadcast() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        let (tx1, mut rx1) = mpsc::unbounded_channel();
        let (tx2, mut rx2) = mpsc::unbounded_channel();

        let p1 = Player::new("p1".to_string(), "A".to_string(), "#F00".to_string(), tx1);
        let p2 = Player::new("p2".to_string(), "B".to_string(), "#0F0".to_string(), tx2);
        room.add_player(p1).unwrap();
        room.add_player(p2).unwrap();

        let msg = ServerMessage::Error {
            code: "TEST".to_string(),
            message: "test".to_string(),
        };
        room.broadcast(&msg);

        assert!(rx1.try_recv().is_ok());
        assert!(rx2.try_recv().is_ok());
    }

    #[test]
    fn test_broadcast_except() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        let (tx1, mut rx1) = mpsc::unbounded_channel();
        let (tx2, mut rx2) = mpsc::unbounded_channel();

        let p1 = Player::new("p1".to_string(), "A".to_string(), "#F00".to_string(), tx1);
        let p2 = Player::new("p2".to_string(), "B".to_string(), "#0F0".to_string(), tx2);
        room.add_player(p1).unwrap();
        room.add_player(p2).unwrap();

        let msg = ServerMessage::Error {
            code: "TEST".to_string(),
            message: "test".to_string(),
        };
        room.broadcast_except(&msg, "p1");

        assert!(rx1.try_recv().is_err()); // p1 should NOT receive
        assert!(rx2.try_recv().is_ok());  // p2 should receive
    }

    #[test]
    fn test_spawn_dice_with_physics() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        let player = make_player("p1", "Gandalf");
        room.add_player(player).unwrap();

        let result = room.spawn_dice_with_physics("p1", vec![
            ("d1".to_string(), DiceType::D6),
        ]);
        assert!(result.is_ok());
        assert_eq!(room.dice_count(), 1);
        assert!(room.dice.get("d1").unwrap().body_handle.is_some());
    }

    #[test]
    fn spawned_die_wakes_sim_and_falls_without_interaction() {
        // Regression: a spawned die used to hang mid-air until some other
        // interaction woke the loop. Spawn must set is_simulating (so the worker
        // ticks) and mark the die rolling, so it drops from SPAWN_HEIGHT on its own.
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();
        room.spawn_dice_with_physics("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();

        assert!(room.is_simulating, "spawn must wake the sim loop");
        assert!(room.dice.get("d1").unwrap().is_rolling, "spawned die is active (falling)");

        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();
        let y0 = room.physics.get_position(handle).unwrap()[1];
        for _ in 0..30 {
            room.physics.step();
        }
        let y1 = room.physics.get_position(handle).unwrap()[1];
        assert!(y1 < y0 - 0.5, "die must fall on its own without interaction: {y0} -> {y1}");
    }

    #[test]
    fn test_spawn_dice_rejects_duplicate_dice_ids() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();

        assert_eq!(room.spawn_dice("p1", vec![
            ("d1".to_string(), DiceType::D20),
            ("d1".to_string(), DiceType::D6),
        ]).unwrap_err(), RoomError::DuplicateDiceId);
    }

    #[test]
    fn test_spawn_dice_rejects_duplicate_owned_inventory_die() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();

        room.spawn_dice("p1", vec![SpawnDiceEntry {
            id: "d1".to_string(),
            dice_type: DiceType::D20,
            presentation: Some(make_presentation("die_lucky_d20")),
            position: None,
            rotation: None,
        }]).unwrap();

        let duplicate = room.spawn_dice("p1", vec![SpawnDiceEntry {
            id: "d2".to_string(),
            dice_type: DiceType::D20,
            presentation: Some(make_presentation("die_lucky_d20")),
            position: None,
            rotation: None,
        }]);

        assert_eq!(duplicate.unwrap_err(), RoomError::DuplicateInventoryDie);
        assert_eq!(room.dice_count(), 1);
    }

    #[test]
    fn test_spawn_dice_preserves_presentation_metadata() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        let player = make_player("p1", "Gandalf");
        room.add_player(player).unwrap();

        let presentation = make_presentation("die_lucky_d20");

        let spawned = room.spawn_dice("p1", vec![SpawnDiceEntry {
            id: "d1".to_string(),
            dice_type: DiceType::D20,
            presentation: Some(presentation.clone()),
            position: None,
            rotation: None,
        }]).unwrap();

        assert_eq!(spawned[0].presentation.as_ref(), Some(&presentation));
        assert_eq!(room.dice.get("d1").unwrap().presentation.as_ref(), Some(&presentation));
        match room.build_room_state("p1") {
            ServerMessage::RoomState { dice, .. } => {
                assert_eq!(dice[0].presentation.as_ref(), Some(&presentation));
            }
            _ => panic!("Expected room state"),
        }
    }

    #[test]
    fn test_roll_marks_dice_as_rolling() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        let player = make_player("p1", "Gandalf");
        room.add_player(player).unwrap();
        room.spawn_dice_with_physics("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();

        let rolled = room.roll_player_dice("p1", None).expect("roll accepted");
        assert_eq!(rolled.dice_ids.len(), 1);
        assert_eq!(rolled.generation, 1);
        assert!(room.dice.get("d1").unwrap().is_rolling);
        assert!(room.is_simulating);
    }

    #[test]
    fn explicit_roll_completion_is_consumed_once_and_resettle_does_not_repeat() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        let mut player = make_player("p1", "Gandalf");
        player.user_id = Some("51111111-1111-4111-8111-111111111111".to_string());
        room.add_player(player).unwrap();
        room.spawn_dice_with_physics(
            "p1",
            vec![("d2".to_string(), DiceType::D20), ("d1".to_string(), DiceType::D6)],
        ).unwrap();

        let started = room.roll_player_dice("p1", None).expect("roll accepted");
        assert_eq!(started.dice_ids, ["d1", "d2"]);
        for (dice_id, face) in [("d1", 4), ("d2", 17)] {
            let die = room.dice.get_mut(dice_id).unwrap();
            die.is_rolling = false;
            die.face_value = Some(face);
        }

        let completed = room.take_completed_rolls();
        assert_eq!(completed.len(), 1);
        assert_eq!(completed[0].generation, 1);
        assert_eq!(completed[0].user_id.as_deref(), Some("51111111-1111-4111-8111-111111111111"));
        assert_eq!(
            completed[0].results.iter()
                .map(|result| result.dice_id.as_str())
                .collect::<Vec<_>>(),
            ["d1", "d2"]
        );
        assert_eq!(completed[0].total, 21);
        assert!(room.take_completed_rolls().is_empty());

        let die = room.dice.get_mut("d1").unwrap();
        die.is_rolling = true;
        die.face_value = None;
        die.is_rolling = false;
        die.face_value = Some(5);
        assert!(room.take_completed_rolls().is_empty());
    }

    #[test]
    fn newer_explicit_roll_supersedes_unfinished_generation_and_freezes_identity_and_dice() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();
        room.spawn_dice_with_physics("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();

        let first = room.roll_player_dice("p1", None).expect("first roll");
        assert_eq!(first.generation, 1);
        room.players.get_mut("p1").unwrap().user_id =
            Some("52222222-2222-4222-8222-222222222222".to_string());
        room.spawn_dice_with_physics("p1", vec![("d2".to_string(), DiceType::D8)]).unwrap();
        let second = room.roll_player_dice("p1", None).expect("second roll");
        assert_eq!(second.generation, 2);
        assert_eq!(second.dice_ids, ["d1", "d2"]);

        for (dice_id, face) in [("d1", 2), ("d2", 7)] {
            let die = room.dice.get_mut(dice_id).unwrap();
            die.is_rolling = false;
            die.face_value = Some(face);
        }
        let completed = room.take_completed_rolls();
        assert_eq!(completed.len(), 1);
        assert_eq!(completed[0].generation, 2);
        assert_eq!(completed[0].user_id.as_deref(), Some("52222222-2222-4222-8222-222222222222"));
    }

    #[test]
    fn guest_roll_never_retroactively_captures_later_authentication() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Guest")).unwrap();
        room.spawn_dice_with_physics("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        room.roll_player_dice("p1", None).expect("guest roll");
        room.players.get_mut("p1").unwrap().user_id =
            Some("53333333-3333-4333-8333-333333333333".to_string());
        let die = room.dice.get_mut("d1").unwrap();
        die.is_rolling = false;
        die.face_value = Some(6);

        let completed = room.take_completed_rolls();
        assert_eq!(completed.len(), 1);
        assert!(completed[0].user_id.is_none());
    }

    #[test]
    fn explicit_roll_completion_uses_only_the_initially_rolled_dice_set() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();
        room.spawn_dice_with_physics("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        let started = room.roll_player_dice("p1", None).expect("roll accepted");
        assert_eq!(started.dice_ids, ["d1"]);

        room.spawn_dice_with_physics("p1", vec![("later".to_string(), DiceType::D20)]).unwrap();
        let first = room.dice.get_mut("d1").unwrap();
        first.is_rolling = false;
        first.face_value = Some(4);

        let completed = room.take_completed_rolls();
        assert_eq!(completed.len(), 1);
        assert_eq!(completed[0].results.len(), 1);
        assert_eq!(completed[0].results[0].dice_id, "d1");
        assert_eq!(completed[0].total, 4);
        assert!(room.dice.get("later").unwrap().is_rolling);
    }

    #[test]
    fn removing_every_tracked_die_ends_the_roll_before_same_id_can_be_reused() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();
        room.spawn_dice_with_physics("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        assert_eq!(
            room.roll_player_dice("p1", None).expect("first roll").generation,
            1
        );

        // The removal sweeps the whole roll away: nothing survives to report.
        assert_eq!(room.remove_dice("p1", &["d1".to_string()]), ["d1"]);
        assert!(room.players["p1"].pending_roll.is_none());
        room.spawn_dice_with_physics("p1", vec![("d1".to_string(), DiceType::D20)]).unwrap();
        let replacement = room.dice.get_mut("d1").unwrap();
        replacement.is_rolling = false;
        replacement.face_value = Some(17);
        assert!(
            room.take_completed_rolls().is_empty(),
            "a replacement entity must not complete the removed die's generation"
        );

        assert_eq!(
            room.roll_player_dice("p1", None).expect("replacement roll").generation,
            2,
            "ending the roll must not reuse the monotonic generation"
        );
    }

    #[test]
    fn completing_a_roll_records_it_in_the_recent_roll_ring() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();
        assert!(room.recent_rolls().is_empty());

        room.spawn_dice_with_physics(
            "p1",
            vec![
                ("d1".to_string(), DiceType::D6),
                ("d2".to_string(), DiceType::D20),
            ],
        )
        .unwrap();
        room.roll_player_dice("p1", None).expect("roll accepted");
        for (dice_id, face) in [("d1", 3), ("d2", 20)] {
            let die = room.dice.get_mut(dice_id).unwrap();
            die.is_rolling = false;
            die.face_value = Some(face);
        }
        assert_eq!(room.take_completed_rolls().len(), 1);

        let history = room.recent_rolls();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].player_id, "p1");
        assert_eq!(history[0].player_name, "Gandalf");
        assert_eq!(history[0].total, 23);
        assert_eq!(
            history[0].dice,
            [
                RecentRollDie { dice_type: DiceType::D6, face_value: 3 },
                RecentRollDie { dice_type: DiceType::D20, face_value: 20 },
            ]
        );
    }

    /// Roll one d6 for `p1` under `saved_roll_name`, settle it, and return the
    /// name as the room actually retained it.
    fn recorded_saved_roll_name(saved_roll_name: Option<&str>) -> Option<String> {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();
        room.spawn_dice_with_physics("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        room.roll_player_dice("p1", saved_roll_name).expect("roll accepted");
        let die = room.dice.get_mut("d1").unwrap();
        die.is_rolling = false;
        die.face_value = Some(4);
        assert_eq!(room.take_completed_rolls().len(), 1);
        room.recent_rolls()[0].saved_roll_name.clone()
    }

    #[test]
    fn a_saved_roll_name_rides_the_roll_into_the_recent_roll_ring() {
        assert_eq!(
            recorded_saved_roll_name(Some("Sneak Attack")).as_deref(),
            Some("Sneak Attack"),
        );
    }

    #[test]
    fn a_plain_roll_records_no_saved_roll_name() {
        assert_eq!(recorded_saved_roll_name(None), None);
    }

    /// The name is unvalidated client text, so ingestion — not the renderer —
    /// is what keeps room state bounded: a megabyte of name must not be
    /// retained per roll just because the ring caps the number of entries.
    #[test]
    fn saved_roll_names_are_capped_on_ingestion() {
        let huge = "n".repeat(100_000);
        let kept = recorded_saved_roll_name(Some(&huge)).expect("a long name still names the roll");
        assert_eq!(kept.chars().count(), SAVED_ROLL_NAME_MAX_LEN);
        assert_eq!(kept, "n".repeat(SAVED_ROLL_NAME_MAX_LEN));
    }

    /// Truncation counts characters, not bytes: slicing a multi-byte codepoint
    /// in half would panic and take the roll's whole completion with it.
    #[test]
    fn saved_roll_name_truncation_respects_codepoint_boundaries() {
        let kept = recorded_saved_roll_name(Some(&"\u{1F3B2}".repeat(100)))
            .expect("an emoji name still names the roll");
        assert_eq!(kept.chars().count(), SAVED_ROLL_NAME_MAX_LEN);
    }

    #[test]
    fn saved_roll_names_are_collapsed_to_one_line_on_ingestion() {
        assert_eq!(
            recorded_saved_roll_name(Some("  Sneak\n\tAttack  ")).as_deref(),
            Some("Sneak Attack"),
            "control characters and runs of whitespace collapse to single spaces",
        );
    }

    /// "Sent whitespace" and "sent nothing" must reach display surfaces as the
    /// same state, so nothing has to render an empty label.
    #[test]
    fn a_blank_saved_roll_name_is_dropped_on_ingestion() {
        for blank in ["", "   ", "\n\t"] {
            assert_eq!(recorded_saved_roll_name(Some(blank)), None, "blank: {blank:?}");
        }
    }

    #[test]
    fn the_recent_roll_ring_keeps_only_the_newest_entries() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();

        // One more roll than the ring holds, each with a distinguishable total.
        for round in 1..=(RECENT_ROLL_HISTORY as u32 + 1) {
            room.spawn_dice_with_physics("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
            room.roll_player_dice("p1", None).expect("roll accepted");
            let die = room.dice.get_mut("d1").unwrap();
            die.is_rolling = false;
            die.face_value = Some(round % 6 + 1);
            assert_eq!(room.take_completed_rolls().len(), 1);
            room.remove_dice("p1", &["d1".to_string()]);
        }

        let history = room.recent_rolls();
        assert_eq!(history.len(), RECENT_ROLL_HISTORY);
        assert_eq!(
            history.iter().map(|roll| roll.total).collect::<Vec<_>>(),
            (2..=(RECENT_ROLL_HISTORY as u32 + 1))
                .map(|round| round % 6 + 1)
                .collect::<Vec<_>>(),
            "the oldest roll is dropped, newest stays last"
        );

        // #255: the sequence counts every roll the room ever completed, not the
        // entries the ring still holds — so the gap left by the evicted roll 1
        // is visible to a reader holding a high-water mark.
        assert_eq!(
            history.iter().map(|roll| roll.sequence).collect::<Vec<_>>(),
            (2..=(RECENT_ROLL_HISTORY as u64 + 1)).collect::<Vec<_>>(),
            "sequences are 1-based, strictly increasing, and never renumbered"
        );
    }

    /// A roll whose dice all vanished never enters the ring (#226), so it must
    /// not burn a sequence number either — otherwise a reader would infer an
    /// overflow that never happened.
    #[test]
    fn a_roll_with_no_surviving_dice_consumes_no_sequence_number() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();

        // Roll 1: settles normally.
        room.spawn_dice_with_physics("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        room.roll_player_dice("p1", None).expect("roll accepted");
        let die = room.dice.get_mut("d1").unwrap();
        die.is_rolling = false;
        die.face_value = Some(4);
        assert_eq!(room.take_completed_rolls().len(), 1);
        room.remove_dice("p1", &["d1".to_string()]);

        // Roll 2: every die is removed before it settles.
        room.spawn_dice_with_physics("p1", vec![("d2".to_string(), DiceType::D6)]).unwrap();
        room.roll_player_dice("p1", None).expect("roll accepted");
        room.remove_dice("p1", &["d2".to_string()]);
        room.take_completed_rolls();

        // Roll 3: settles normally again.
        room.spawn_dice_with_physics("p1", vec![("d3".to_string(), DiceType::D6)]).unwrap();
        room.roll_player_dice("p1", None).expect("roll accepted");
        let die = room.dice.get_mut("d3").unwrap();
        die.is_rolling = false;
        die.face_value = Some(2);
        assert_eq!(room.take_completed_rolls().len(), 1);

        assert_eq!(
            room.recent_rolls().iter().map(|roll| roll.sequence).collect::<Vec<_>>(),
            vec![1, 2],
            "only rolls that reach the ring take a sequence number"
        );
    }

    #[test]
    fn removing_part_of_a_roll_completes_it_from_the_settled_survivors() {
        // Issue #226: a removal used to cancel `pending_roll`, so a player who
        // tidied one die off the table lost the whole result. The survivors have
        // all landed here, so the roll is completable the moment the die leaves.
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();
        room.spawn_dice_with_physics(
            "p1",
            vec![
                ("d1".to_string(), DiceType::D6),
                ("d2".to_string(), DiceType::D6),
                ("d3".to_string(), DiceType::D20),
            ],
        ).unwrap();
        room.roll_player_dice("p1", None).expect("roll accepted");
        for (dice_id, face) in [("d1", 4), ("d2", 5)] {
            let die = room.dice.get_mut(dice_id).unwrap();
            die.is_rolling = false;
            die.face_value = Some(face);
        }
        // d3 is still in the air, so nothing completes yet.
        assert!(room.take_completed_rolls().is_empty());

        // Model a host that has released the loop. The removal takes away the
        // very die keeping it alive, so the roll must be left ASKING for the
        // tick that drains it rather than trusting the loop to still be there.
        room.is_simulating = false;
        assert_eq!(room.remove_dice("p1", &["d3".to_string()]), ["d3"]);
        assert!(
            room.is_simulating,
            "the host must be woken to drain a roll that just became completable"
        );

        let completed = room.take_completed_rolls();
        assert_eq!(completed.len(), 1);
        assert_eq!(completed[0].generation, 1);
        assert_eq!(
            completed[0].results.iter().map(|r| r.dice_id.as_str()).collect::<Vec<_>>(),
            ["d1", "d2"],
            "the removed die must not appear in the results"
        );
        assert_eq!(completed[0].total, 9);
        assert!(
            room.take_completed_rolls().is_empty(),
            "the shrunk roll is still consumed exactly once"
        );
    }

    #[test]
    fn a_shrunk_roll_completes_later_from_survivors_still_in_the_air() {
        // The other half of #226: the removed die is the one that had ALREADY
        // landed, so the roll stays open and finishes the ordinary way.
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();
        room.spawn_dice_with_physics(
            "p1",
            vec![("d1".to_string(), DiceType::D6), ("d2".to_string(), DiceType::D6)],
        ).unwrap();
        room.roll_player_dice("p1", None).expect("roll accepted");
        let settled = room.dice.get_mut("d1").unwrap();
        settled.is_rolling = false;
        settled.face_value = Some(3);

        assert_eq!(room.remove_dice("p1", &["d1".to_string()]), ["d1"]);
        assert!(
            room.take_completed_rolls().is_empty(),
            "a survivor is still rolling, so the roll is not finished"
        );

        let airborne = room.dice.get_mut("d2").unwrap();
        airborne.is_rolling = false;
        airborne.face_value = Some(6);
        let completed = room.take_completed_rolls();
        assert_eq!(completed.len(), 1);
        assert_eq!(
            completed[0].results.iter().map(|r| r.dice_id.as_str()).collect::<Vec<_>>(),
            ["d2"]
        );
        assert_eq!(completed[0].total, 6);
    }

    #[test]
    fn a_reused_id_cannot_rejoin_the_roll_it_was_removed_from() {
        // The safety property the old cancellation existed for, under the new
        // complete-from-survivors semantics: the removed id leaves the pending
        // set, so an entity respawned under it is not part of that generation.
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();
        room.spawn_dice_with_physics(
            "p1",
            vec![("d1".to_string(), DiceType::D6), ("d2".to_string(), DiceType::D6)],
        ).unwrap();
        room.roll_player_dice("p1", None).expect("roll accepted");

        assert_eq!(room.remove_dice("p1", &["d1".to_string()]), ["d1"]);
        room.spawn_dice_with_physics("p1", vec![("d1".to_string(), DiceType::D20)]).unwrap();
        for (dice_id, face) in [("d1", 17), ("d2", 2)] {
            let die = room.dice.get_mut(dice_id).unwrap();
            die.is_rolling = false;
            die.face_value = Some(face);
        }

        let completed = room.take_completed_rolls();
        assert_eq!(completed.len(), 1);
        assert_eq!(
            completed[0].results.iter().map(|r| r.dice_id.as_str()).collect::<Vec<_>>(),
            ["d2"],
            "a replacement entity must not satisfy a roll it never joined"
        );
        assert_eq!(completed[0].total, 2);
    }

    #[test]
    fn removing_dice_outside_the_roll_leaves_it_untouched() {
        // Negative control: only dice the roll captured shrink it. A die spawned
        // after the roll started is not part of it, so removing it must neither
        // shrink the set nor wake the host.
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();
        room.spawn_dice_with_physics("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        room.roll_player_dice("p1", None).expect("roll accepted");
        room.spawn_dice_with_physics("p1", vec![("later".to_string(), DiceType::D6)]).unwrap();
        room.is_simulating = false;

        assert_eq!(room.remove_dice("p1", &["later".to_string()]), ["later"]);
        assert_eq!(room.players["p1"].pending_roll.as_ref().unwrap().dice_ids, ["d1"]);
        assert!(!room.is_simulating, "an unrelated removal must not wake the host");
        assert!(room.take_completed_rolls().is_empty());
    }

    #[test]
    fn spawn_settling_without_explicit_roll_never_completes() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();
        room.spawn_dice_with_physics("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        let die = room.dice.get_mut("d1").unwrap();
        die.is_rolling = false;
        die.face_value = Some(3);
        assert!(room.take_completed_rolls().is_empty());
    }

    #[test]
    fn test_physics_tick_produces_snapshots() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        let player = make_player("p1", "Gandalf");
        room.add_player(player).unwrap();
        room.spawn_dice_with_physics("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        room.roll_player_dice("p1", None);

        // Snapshots are sent every tick at 60Hz
        let (snap1, _, _) = room.physics_tick();
        assert!(snap1.is_some(), "Every tick should produce a snapshot at 60Hz");
    }

    #[test]
    fn test_physics_tick_resets_escaped_die() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        let player = make_player("p1", "Gandalf");
        room.add_player(player).unwrap();
        room.spawn_dice_with_physics("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();

        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();
        // Push the die just past this room's X escape threshold (bounds-relative).
        let escaped_x = room.bounds.escape_half_x() + 1.0;
        room.physics.reset_body_to_position(handle, [escaped_x, 2.0, 0.0]);
        room.dice.get_mut("d1").unwrap().position = [escaped_x, 2.0, 0.0];

        let _ = room.physics_tick();

        let die = room.dice.get("d1").unwrap();
        assert!(
            !is_outside_escape_bounds(die.position, &room.bounds),
            "Escaped die should be reset inside bounds, got {:?}",
            die.position
        );
        assert!(die.is_rolling, "Reset die should continue through normal settling flow");
        assert!(die.drag_state.is_none(), "Resetting an escaped die should cancel drag state");
    }

    #[test]
    fn test_dice_eventually_settle() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        let player = make_player("p1", "Test");
        room.add_player(player).unwrap();
        room.spawn_dice_with_physics("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        room.roll_player_dice("p1", None);

        // Run simulation for up to 20 seconds (1200 ticks)
        // Narrower 9:16 arena causes more wall bounces, needs more settling time
        let mut settled = false;
        for _ in 0..1200 {
            let (_, newly_settled, _) = room.physics_tick();
            if !newly_settled.is_empty() {
                settled = true;
                break;
            }
        }

        assert!(settled, "Dice should settle within 20 seconds");
        assert!(!room.is_simulating, "Room should stop simulating after all dice settle");

        let die = room.dice.get("d1").unwrap();
        assert!(die.face_value.is_some(), "Settled die should have a face value");
        let value = die.face_value.unwrap();
        assert!((1..=6).contains(&value), "D6 should show 1-6, got {value}");
    }

    // --- Carried-dice spawn (explicit position/rotation, Shared-ADR-005) ---

    fn carried_request(id: &str, position: [f32; 3], rotation: Option<[f32; 4]>) -> DiceSpawnRequest {
        DiceSpawnRequest {
            id: id.to_string(),
            dice_type: DiceType::D6,
            presentation: None,
            position: Some(position),
            rotation,
        }
    }

    #[test]
    fn test_spawn_honors_explicit_position() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Test")).unwrap();
        let placed = [1.5, 0.6, -2.0];
        room.spawn_dice_with_physics("p1", vec![carried_request("d1", placed, None)]).unwrap();
        let die = room.dice.get("d1").unwrap();
        assert_eq!(die.position, placed, "carried die spawns at its exact resting position");
    }

    #[test]
    fn test_spawn_clamps_out_of_bounds_position() {
        use crate::physics::{CEILING_Y, GROUND_Y};
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Test")).unwrap();
        // A stray/hostile position far outside the arena must be pinned inside.
        room.spawn_dice_with_physics("p1", vec![carried_request("d1", [1000.0, 500.0, -1000.0], None)])
            .unwrap();
        let die = room.dice.get("d1").unwrap();
        assert!(die.position[0].abs() <= room.bounds.half_x, "x clamped inside arena, got {}", die.position[0]);
        assert!(die.position[2].abs() <= room.bounds.half_z, "z clamped inside arena, got {}", die.position[2]);
        assert!(
            die.position[1] <= CEILING_Y && die.position[1] >= GROUND_Y,
            "y clamped to arena height, got {}",
            die.position[1]
        );
    }

    #[test]
    fn test_spawn_honors_rotation_and_reproduces_face() {
        use crate::face_detection::detect_face_value;
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Test")).unwrap();
        let carried_rot = [0.0f32, 0.0, 0.0, 1.0];
        room.spawn_dice_with_physics("p1", vec![carried_request("d1", [0.0, 0.6, 0.0], Some(carried_rot))])
            .unwrap();
        let die = room.dice.get("d1").unwrap();
        // Quaternion equality up to sign/normalization: dot ≈ ±1.
        let dot = die.rotation[0] * carried_rot[0]
            + die.rotation[1] * carried_rot[1]
            + die.rotation[2] * carried_rot[2]
            + die.rotation[3] * carried_rot[3];
        assert!(dot.abs() > 0.999, "carried orientation applied to body, got {:?}", die.rotation);
        // Whatever face that orientation shows is what the settle detector will report.
        assert_eq!(
            detect_face_value(die.rotation, DiceType::D6),
            detect_face_value(carried_rot, DiceType::D6),
            "carried orientation reproduces the same face"
        );
    }

    #[test]
    fn test_carried_die_settles_without_wandering() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Test")).unwrap();
        // Flat (identity) orientation, small drop: no horizontal launch.
        let placed = [1.0f32, 1.0, -1.5];
        room.spawn_dice_with_physics("p1", vec![carried_request("d1", placed, Some([0.0, 0.0, 0.0, 1.0]))])
            .unwrap();
        let mut settled = false;
        for _ in 0..600 {
            let (_, newly, _) = room.physics_tick();
            if !newly.is_empty() {
                settled = true;
                break;
            }
        }
        assert!(settled, "carried die settles");
        let die = room.dice.get("d1").unwrap();
        assert!(die.face_value.is_some(), "settled carried die has a face value");
        assert!((die.position[0] - placed[0]).abs() < 0.75, "x stayed near placed, got {}", die.position[0]);
        assert!((die.position[2] - placed[2]).abs() < 0.75, "z stayed near placed, got {}", die.position[2]);
    }

    // --- Host-resizable arena (Shared-ADR-009) ---

    fn settle_one(room: &mut Room) {
        for _ in 0..400 {
            let (_, settled, _) = room.physics_tick();
            if !settled.is_empty() {
                break;
            }
        }
    }

    #[test]
    fn test_set_arena_is_host_gated() {
        let mut room = Room::new("t".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Host")).unwrap();
        room.add_player(make_player("p2", "Guest")).unwrap();
        room.host_id = Some("p1".to_string());
        let before = room.bounds;
        assert_eq!(room.set_arena("p2", 1.0, None).unwrap_err(), RoomError::NotHost);
        assert_eq!(room.bounds, before, "a non-host resize leaves the arena unchanged");
    }

    #[test]
    fn test_set_arena_changes_bounds_and_returns_config() {
        let mut room = Room::new("t".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Host")).unwrap();
        room.host_id = Some("p1".to_string());

        let config = room.set_arena("p1", 16.0 / 9.0, None).unwrap().unwrap();
        let expected = ArenaBounds::from_aspect(16.0 / 9.0);
        assert!((room.bounds.half_x - expected.half_x).abs() < 1e-4);
        assert!((room.bounds.half_z - expected.half_z).abs() < 1e-4);
        assert!((config.arena_half_x - expected.half_x).abs() < 1e-4);
        assert!((config.arena_half_z - expected.half_z).abs() < 1e-4);

        // 16:9 is the transpose of 9:16 (area preserved by from_aspect).
        let portrait = ArenaBounds::from_aspect(9.0 / 16.0);
        assert!((room.bounds.half_x - portrait.half_z).abs() < 1e-3);
        assert!((room.bounds.half_z - portrait.half_x).abs() < 1e-3);
    }

    #[test]
    fn test_set_arena_area_resizes_without_changing_shape() {
        let mut room = Room::new("t".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Host")).unwrap();
        room.host_id = Some("p1".to_string());

        let config = room.set_arena("p1", 9.0 / 16.0, Some(369.0)).unwrap().unwrap();
        assert!((4.0 * config.arena_half_x * config.arena_half_z - 369.0).abs() < 0.01);
        assert!((config.arena_half_x / config.arena_half_z - 9.0 / 16.0).abs() < 1e-4);
        assert_eq!(room.bounds.half_x, config.arena_half_x);

        // Every die of a full table still starts under the lid on the smallest floor.
        for hundredths in 30..=360u16 {
            room.set_arena("p1", f32::from(hundredths) / 100.0, Some(0.0)).unwrap();
            for n in 0..MAX_DICE {
                let y = generate_spawn_position(n, &room.bounds)[1];
                assert!(y > 3.0 && y < crate::physics::CEILING_Y - 1.0, "die {n} at {y}, shape {hundredths}");
            }
        }
    }

    #[test]
    fn test_set_arena_leaves_centered_die_and_body_intact() {
        let mut room = Room::new("t".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Host")).unwrap();
        room.host_id = Some("p1".to_string());
        room.spawn_dice_with_physics("p1", vec![carried_request("d1", [0.0, 0.6, 0.0], Some([0.0, 0.0, 0.0, 1.0]))])
            .unwrap();
        settle_one(&mut room);
        let pos_before = room.dice.get("d1").unwrap().position;
        let face_before = room.dice.get("d1").unwrap().face_value;

        // Square arena still contains the center: the die must not move.
        room.set_arena("p1", 1.0, None).unwrap();
        let die = room.dice.get("d1").unwrap();
        assert_eq!(die.position, pos_before, "a centered die is untouched by a resize");
        assert_eq!(die.face_value, face_before, "face unchanged");
        assert!(die.body_handle.is_some());
        // The die body survives the arena rebuild — its position is still readable.
        assert!(room.physics.get_position(die.body_handle.unwrap()).is_some());
    }

    #[test]
    fn test_set_arena_pulls_outside_die_in_preserving_face() {
        // Wide arena, a settled die near the +X wall.
        let mut room = Room::new("t".to_string(), ArenaBounds::from_aspect(2.4));
        room.add_player(make_player("p1", "Host")).unwrap();
        room.host_id = Some("p1".to_string());
        let far_x = room.bounds.half_x - 0.5;
        room.spawn_dice_with_physics("p1", vec![carried_request("d1", [far_x, 0.6, 0.0], Some([0.0, 0.0, 0.0, 1.0]))])
            .unwrap();
        settle_one(&mut room);
        let face_before = room.dice.get("d1").unwrap().face_value;
        let rot_before = room.dice.get("d1").unwrap().rotation;

        // Shrink to portrait: far_x is now well outside the new arena.
        room.set_arena("p1", 9.0 / 16.0, None).unwrap();
        {
            let die = room.dice.get("d1").unwrap();
            assert!(
                die.position[0].abs() <= room.bounds.half_x,
                "die pulled inside the new arena, got x={}",
                die.position[0]
            );
            // Re-enters the settle pipeline so the moved position actually broadcasts.
            assert!(die.is_rolling, "a moved die is marked rolling so its new position is sent");
        }

        // It re-settles in place (at rest, orientation preserved) to the SAME face.
        settle_one(&mut room);
        let die = room.dice.get("d1").unwrap();
        assert!(die.position[0].abs() <= room.bounds.half_x, "stays inside after settling");
        let r = die.rotation;
        let dot = r[0] * rot_before[0] + r[1] * rot_before[1] + r[2] * rot_before[2] + r[3] * rot_before[3];
        assert!(dot.abs() > 0.999, "orientation preserved across the resize move");
        assert_eq!(die.face_value, face_before, "same face after re-settling (no re-roll)");
    }

    /// Tick until nothing is rolling, then read every face.
    fn settled_faces(room: &mut Room) -> std::collections::BTreeMap<String, Option<u32>> {
        for _ in 0..1500 {
            room.physics_tick();
            if room.dice.values().all(|die| !die.is_rolling) {
                break;
            }
        }
        room.dice.values().map(|die| (die.id.clone(), die.face_value)).collect()
    }

    #[test]
    fn test_shrinking_keeps_every_result_when_dice_share_a_wall() {
        let mut room = Room::new("t".to_string(), ArenaBounds::from_aspect_and_area(16.0 / 9.0, 368.64));
        room.add_player(make_player("p1", "Host")).unwrap();
        room.host_id = Some("p1".to_string());
        let row = (0..7u8).map(|i| carried_request(&format!("d{i}"), [11.1 - f32::from(6 - i) * 1.15, 0.55, 0.0], Some([0.0, 0.0, 0.0, 1.0])));
        room.spawn_dice_with_physics("p1", row).unwrap();
        let before = settled_faces(&mut room);

        room.set_arena("p1", 16.0 / 9.0, Some(92.16)).unwrap();
        assert_eq!(settled_faces(&mut room), before);
        for die in room.dice.values() {
            assert!(die.position[0].abs() < room.bounds.half_x && die.position[2].abs() < room.bounds.half_z);
        }
    }

    #[test]
    fn test_shrinking_a_full_table_keeps_every_result() {
        // Thirty mixed dice do not fit side by side on the smallest table, so some have
        // to tumble. A second resize arrives while they still are.
        const KINDS: [DiceType; 7] = [DiceType::D4, DiceType::D6, DiceType::D8, DiceType::D10, DiceType::D10Tens, DiceType::D12, DiceType::D20];
        let aspect = 0.42;
        let mut room = Room::new("t".to_string(), ArenaBounds::from_aspect_and_area(aspect, 368.64));
        room.add_player(make_player("p1", "Host")).unwrap();
        room.host_id = Some("p1".to_string());
        room.spawn_dice_with_physics("p1", (0..MAX_DICE).map(|i| (format!("d{i}"), KINDS[i % KINDS.len()]))).unwrap();
        let before = settled_faces(&mut room);

        room.set_arena("p1", aspect, Some(144.0)).unwrap();
        for _ in 0..5 {
            room.physics_tick();
        }
        room.set_arena("p1", aspect, Some(0.0)).unwrap();
        assert_eq!(settled_faces(&mut room), before);
        for die in room.dice.values() {
            assert_eq!(die.face_value, Some(detect_face_value(die.rotation, die.dice_type)), "the die shows the result it reports");
            assert!(die.kept_face.is_none(), "the next throw is free");
        }
    }

    #[test]
    fn test_resizing_mid_roll_waits_for_the_dice() {
        let mut room = Room::new("t".to_string(), ArenaBounds::from_aspect_and_area(16.0 / 9.0, 368.64));
        room.add_player(make_player("p1", "Host")).unwrap();
        room.host_id = Some("p1".to_string());
        room.spawn_dice_with_physics("p1", (0..12).map(|i| (format!("d{i}"), DiceType::D6))).unwrap();
        settled_faces(&mut room);
        let huge = room.bounds;

        room.roll_player_dice("p1", None).unwrap();
        assert!(room.set_arena("p1", 1.0, Some(144.0)).unwrap().is_none());
        // The last choice wins.
        assert!(room.set_arena("p1", 16.0 / 9.0, Some(92.16)).unwrap().is_none());
        let mut thrown = Vec::new();
        for _ in 0..1500 {
            room.physics_tick();
            thrown.extend(room.take_completed_rolls());
            if !thrown.is_empty() {
                break;
            }
            assert_eq!(room.bounds, huge, "the walls stay put during the throw");
        }
        assert!(room.is_simulating, "one more tick applies the new table");
        let after = settled_faces(&mut room);
        assert_eq!(room.bounds, ArenaBounds::from_aspect_and_area(16.0 / 9.0, 92.16));
        for result in &thrown[0].results {
            assert_eq!(after[&result.dice_id], Some(result.face_value));
        }
        assert!(room.set_arena("p1", 1.0, None).unwrap().is_some(), "a still table resizes at once");
    }

    #[test]
    fn test_losing_connection_mid_drag_lets_go_of_the_die() {
        for leaves in [false, true] {
            let mut room = Room::new("t".to_string(), ArenaBounds::from_aspect_and_area(16.0 / 9.0, 368.64));
            room.add_player(make_player("p1", "Host")).unwrap();
            room.add_player(make_player("p2", "Guest")).unwrap();
            room.host_id = Some("p1".to_string());
            room.spawn_dice_with_physics("p1", vec![("held".to_string(), DiceType::D6)]).unwrap();
            settled_faces(&mut room);
            // The guest is the roller, so they may hold the host's die.
            set_roller(&mut room, Some("p2"));
            room.start_drag("p2", "held", [0.0; 3], [10.0, 3.0, 0.0]).unwrap();
            assert!(room.set_arena("p1", 1.0, Some(144.0)).unwrap().is_none());

            if leaves {
                room.remove_player("p2");
            } else {
                room.mark_disconnected("p2");
            }
            assert!(settled_faces(&mut room)["held"].is_some());
            for _ in 0..600 {
                room.physics_tick();
            }
            assert!((room.bounds.half_x - 6.0).abs() < 1e-3, "the waiting table was applied");
            assert!(!room.is_simulating);
            room.start_drag("p1", "held", [0.0; 3], [0.0, 3.0, 0.0]).unwrap();
        }
    }

    #[test]
    fn test_resizing_on_a_tilted_phone_keeps_every_result() {
        let mut room = Room::new("t".to_string(), ArenaBounds::from_aspect_and_area(16.0 / 9.0, 368.64));
        room.add_player(make_player("p1", "Host")).unwrap();
        room.host_id = Some("p1".to_string());
        set_motion_control(&mut room, MotionControl::OwnDice);
        room.spawn_dice_with_physics("p1", (0..MAX_DICE).map(|i| (format!("d{i}"), DiceType::D20))).unwrap();
        let before = settled_faces(&mut room);
        room.set_motion_field("p1", [8.8, 0.16, 0.0]).unwrap();
        room.physics_tick();
        room.set_arena("p1", 9.0 / 16.0, Some(92.16)).unwrap().expect("a lean is not a throw");
        for _ in 0..60 {
            room.set_motion_field("p1", [8.8, 0.16, 0.0]).unwrap();
            room.physics_tick();
        }
        room.set_motion_field("p1", [0.0, 0.0, 0.0]).unwrap();
        assert_eq!(settled_faces(&mut room), before);
    }

    #[test]
    fn test_kept_results_end_when_the_table_is_still_or_shaken() {
        let resized = || {
            let mut room = Room::new("t".to_string(), ArenaBounds::from_aspect_and_area(16.0 / 9.0, 368.64));
            room.add_player(make_player("p1", "Host")).unwrap();
            room.host_id = Some("p1".to_string());
            set_motion_control(&mut room, MotionControl::OwnDice);
            for (id, x) in [("near", 0.0), ("far", 10.0)] {
                room.spawn_dice_with_physics("p1", vec![carried_request(id, [x, 0.6, 0.0], Some([0.0, 0.0, 0.0, 1.0]))]).unwrap();
            }
            settled_faces(&mut room);
            room.set_arena("p1", 16.0 / 9.0, Some(92.16)).unwrap();
            assert_eq!(room.dice["near"].kept_face, Some(6));
            room
        };
        let mut removed = resized();
        removed.remove_dice("p1", &["far".to_string()]);
        removed.physics_tick();
        assert_eq!(removed.dice["near"].kept_face, None);

        let mut shaken = resized();
        shaken.set_motion_field_with_angular("p1", [70.0, 380.0, 0.0], [0.0, 0.0, 450.0]).unwrap();
        shaken.physics_tick();
        assert!(shaken.dice.values().all(|die| die.kept_face.is_none()));
    }

    #[test]
    fn test_carried_die_is_never_put_on_top_of_the_lid() {
        for y in [10.5, 99.0] {
            let mut room = Room::new("t".to_string(), ArenaBounds::default());
            room.add_player(make_player("p1", "Host")).unwrap();
            room.spawn_dice_with_physics("p1", vec![carried_request("d1", [0.0, y, 0.0], Some([0.0, 0.0, 0.0, 1.0]))]).unwrap();
            settled_faces(&mut room);
            assert!(room.dice["d1"].position[1] < 1.0, "ended at {}", room.dice["d1"].position[1]);
        }
    }

    #[test]
    fn test_carried_dice_squeezed_together_keep_their_results() {
        let mut room = Room::new("t".to_string(), ArenaBounds::from_aspect_and_area(1.0, 0.0));
        room.add_player(make_player("p1", "Host")).unwrap();
        let faces = [[0.0, 0.0, 0.0, 1.0], [std::f32::consts::FRAC_1_SQRT_2, 0.0, 0.0, std::f32::consts::FRAC_1_SQRT_2]];
        for i in 0..8u8 {
            let spawned = room.spawn_dice_with_physics("p1", vec![carried_request(&format!("d{i}"), [9.0, 0.55, 0.2 * f32::from(i)], Some(faces[usize::from(i % 2)]))]).unwrap();
            assert_eq!(spawned[0].position, room.dice[&spawned[0].id].position);
        }
        let settled = settled_faces(&mut room);
        for i in 0..8 {
            assert_eq!(settled[&format!("d{i}")], settled[&format!("d{}", i % 2)], "d{i}");
        }
        assert_ne!(settled["d0"], settled["d1"]);
    }

    #[test]
    fn test_set_arena_uses_collision_margin_not_spawn_margin() {
        // A die resting in the band between the collision clearance (DRAG_WALL_MARGIN
        // ≈ 1.0) and the larger spawn fan-out inset (SPAWN_WALL_MARGIN = 1.6) is a
        // VALID resting spot and must NOT be yanked by a resize — the clamp must use
        // the collision margin, not the spawn margin.
        let mut room = Room::new("t".to_string(), ArenaBounds::from_aspect(1.0)); // half 6
        room.add_player(make_player("p1", "Host")).unwrap();
        room.host_id = Some("p1".to_string());
        room.spawn_dice_with_physics("p1", vec![carried_request("d1", [0.0, 0.6, 0.0], Some([0.0, 0.0, 0.0, 1.0]))])
            .unwrap();
        settle_one(&mut room);

        // Place at x = 4.7: clearance 1.3 from the wall (> 1.0) but within the 1.6
        // spawn inset. Bypass the spawn clamp with a direct body move — dice settle
        // here in normal play.
        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();
        let y = room.dice.get("d1").unwrap().position[1];
        let resting = [4.7, y, 0.0];
        room.physics.move_body_keep_rotation(handle, resting);
        room.dice.get_mut("d1").unwrap().position = resting;

        // Re-apply the SAME square shape: a valid near-wall die must not move.
        room.set_arena("p1", 1.0, None).unwrap();
        let die = room.dice.get("d1").unwrap();
        assert_eq!(die.position, resting, "a valid near-wall die is not yanked by a resize");
        assert!(!die.is_rolling, "an untouched die is not woken");
    }

    #[test]
    fn test_start_drag_own_die() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        let player = make_player("p1", "Gandalf");
        room.add_player(player).unwrap();
        room.spawn_dice("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();

        let result = room.start_drag("p1", "d1", [0.1, 0.0, -0.2], [1.0, 2.0, 3.0]);
        assert!(result.is_ok());
        assert!(room.dice.get("d1").unwrap().drag_state.is_some());
    }

    #[test]
    fn test_cannot_drag_other_players_die() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();
        room.add_player(make_player("p2", "Frodo")).unwrap();
        room.spawn_dice("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();

        let result = room.start_drag("p2", "d1", [0.0; 3], [0.0; 3]);
        assert!(result.is_err());
        assert_eq!(result.unwrap_err(), RoomError::NotOwner);
    }

    #[test]
    fn test_cannot_drag_already_dragged_die() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();
        room.spawn_dice("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();

        room.start_drag("p1", "d1", [0.0; 3], [0.0; 3]).unwrap();
        let result = room.start_drag("p1", "d1", [0.0; 3], [0.0; 3]);
        assert!(result.is_err());
        assert_eq!(result.unwrap_err(), RoomError::AlreadyDragged);
    }

    #[test]
    #[allow(clippy::float_cmp)]
    fn test_update_drag_target() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();
        room.spawn_dice("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        room.start_drag("p1", "d1", [0.0; 3], [1.0, 2.0, 3.0]).unwrap();

        let result = room.update_drag("p1", "d1", [2.0, 2.0, 4.0]);
        assert!(result.is_ok());
        let drag = room.dice.get("d1").unwrap().drag_state.as_ref().unwrap();
        assert_eq!(drag.target_position, [2.0, 2.0, 4.0]);
    }

    #[test]
    fn test_end_drag_clears_state() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();
        room.spawn_dice("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        room.start_drag("p1", "d1", [0.0; 3], [0.0; 3]).unwrap();

        let _ = room.end_drag("p1", "d1", &[]);
        assert!(room.dice.get("d1").unwrap().drag_state.is_none());
    }

    // ── RoomError enum tests ────────────────────────────────────────────────

    #[test]
    fn test_error_room_full_returns_correct_variant() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        for i in 0..MAX_PLAYERS {
            room.add_player(make_player(&format!("p{i}"), &format!("P{i}"))).unwrap();
        }
        assert_eq!(
            room.add_player(make_player("extra", "Extra")).unwrap_err(),
            RoomError::RoomFull
        );
    }

    #[test]
    fn test_error_invalid_name_returns_correct_variant() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        // Empty name
        assert_eq!(
            room.add_player(make_player("p1", "")).unwrap_err(),
            RoomError::InvalidName
        );
        // Name too long (21 chars)
        assert_eq!(
            room.add_player(make_player("p2", &"X".repeat(21))).unwrap_err(),
            RoomError::InvalidName
        );
    }

    #[test]
    fn test_error_dice_full_returns_correct_variant() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Alice")).unwrap();
        let many: Vec<(String, DiceType)> = (0..MAX_DICE)
            .map(|i| (format!("d{i}"), DiceType::D6))
            .collect();
        room.spawn_dice("p1", many).unwrap();
        assert_eq!(
            room.spawn_dice("p1", vec![("extra".to_string(), DiceType::D6)]).unwrap_err(),
            RoomError::DiceLimit
        );
    }

    #[test]
    fn test_error_die_not_found_start_drag() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Alice")).unwrap();
        assert_eq!(
            room.start_drag("p1", "nonexistent", [0.0; 3], [0.0; 3]).unwrap_err(),
            RoomError::DieNotFound
        );
    }

    #[test]
    fn test_error_not_owner_returns_correct_variant() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Alice")).unwrap();
        room.add_player(make_player("p2", "Bob")).unwrap();
        room.spawn_dice("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        assert_eq!(
            room.start_drag("p2", "d1", [0.0; 3], [0.0; 3]).unwrap_err(),
            RoomError::NotOwner
        );
    }

    #[test]
    fn test_error_already_dragged_returns_correct_variant() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Alice")).unwrap();
        room.spawn_dice("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        room.start_drag("p1", "d1", [0.0; 3], [0.0; 3]).unwrap();
        assert_eq!(
            room.start_drag("p1", "d1", [0.0; 3], [0.0; 3]).unwrap_err(),
            RoomError::AlreadyDragged
        );
    }

    #[test]
    fn test_error_not_dragger_returns_correct_variant() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Alice")).unwrap();
        room.add_player(make_player("p2", "Bob")).unwrap();
        room.spawn_dice("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        // p1 starts dragging
        room.start_drag("p1", "d1", [0.0; 3], [0.0; 3]).unwrap();
        // p2 tries to move it — not the dragger
        assert_eq!(
            room.update_drag("p2", "d1", [1.0, 0.0, 0.0]).unwrap_err(),
            RoomError::NotDragger
        );
    }

    #[test]
    fn test_error_not_dragging_update_drag() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Alice")).unwrap();
        room.spawn_dice("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        // Die exists but is not being dragged
        assert_eq!(
            room.update_drag("p1", "d1", [1.0, 0.0, 0.0]).unwrap_err(),
            RoomError::NotDragging
        );
    }

    #[test]
    fn test_error_not_dragging_end_drag() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Alice")).unwrap();
        room.spawn_dice("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        // Die exists but was never dragged
        assert_eq!(
            room.end_drag("p1", "d1", &[]).unwrap_err(),
            RoomError::NotDragging
        );
    }

    #[test]
    fn test_error_not_dragger_end_drag() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Alice")).unwrap();
        room.add_player(make_player("p2", "Bob")).unwrap();
        room.spawn_dice("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        // p1 starts dragging
        room.start_drag("p1", "d1", [0.0; 3], [0.0; 3]).unwrap();
        // p2 tries to end the drag — not the dragger
        assert_eq!(
            room.end_drag("p2", "d1", &[]).unwrap_err(),
            RoomError::NotDragger
        );
    }

    #[test]
    fn test_error_die_not_found_update_drag() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Alice")).unwrap();
        assert_eq!(
            room.update_drag("p1", "nonexistent", [0.0; 3]).unwrap_err(),
            RoomError::DieNotFound
        );
    }

    #[test]
    fn test_error_die_not_found_end_drag() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Alice")).unwrap();
        assert_eq!(
            room.end_drag("p1", "nonexistent", &[]).unwrap_err(),
            RoomError::DieNotFound
        );
    }

    #[test]
    fn test_error_codes_match_wire_protocol() {
        // Verify .code() returns the expected wire strings — these are sent to clients
        assert_eq!(RoomError::RoomFull.code(), "ROOM_FULL");
        assert_eq!(RoomError::InvalidName.code(), "INVALID_NAME");
        assert_eq!(RoomError::DiceLimit.code(), "DICE_LIMIT");
        assert_eq!(RoomError::PlayerNotFound.code(), "PLAYER_NOT_FOUND");
        assert_eq!(RoomError::DieNotFound.code(), "DIE_NOT_FOUND");
        assert_eq!(RoomError::NotOwner.code(), "NOT_OWNER");
        assert_eq!(RoomError::AlreadyDragged.code(), "ALREADY_DRAGGED");
        assert_eq!(RoomError::NotDragger.code(), "NOT_DRAGGER");
        assert_eq!(RoomError::NotDragging.code(), "NOT_DRAGGING");
        assert_eq!(RoomError::NotHost.code(), "NOT_HOST");
    }

    // ── Host role & room settings ────────────────────────────────────────────

    #[test]
    fn test_creator_is_host() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        assert_eq!(room.host_id, None, "Empty room has no host");
        room.add_player(make_player("p1", "Creator")).unwrap();
        assert_eq!(room.host_id.as_deref(), Some("p1"));
        assert!(room.is_host("p1"));

        // A second joiner does not usurp the host.
        room.add_player(make_player("p2", "Joiner")).unwrap();
        assert_eq!(room.host_id.as_deref(), Some("p1"));
        assert!(!room.is_host("p2"));
    }

    #[test]
    fn test_solo_player_is_host() {
        // Solo loopback room: the single player is trivially host.
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("solo", "Solo")).unwrap();
        assert!(room.is_host("solo"));
    }

    #[test]
    fn test_host_transfers_to_oldest_remaining_on_disconnect() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "First")).unwrap();
        room.add_player(make_player("p2", "Second")).unwrap();
        room.add_player(make_player("p3", "Third")).unwrap();
        assert_eq!(room.host_id.as_deref(), Some("p1"));

        // Host leaves — oldest remaining (p2) becomes host.
        room.remove_player("p1");
        assert_eq!(room.host_id.as_deref(), Some("p2"), "Oldest remaining player becomes host");

        // p2 leaves — p3 is now oldest remaining.
        room.remove_player("p2");
        assert_eq!(room.host_id.as_deref(), Some("p3"));
    }

    #[test]
    fn explicit_host_leave_prefers_oldest_connected_player() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Host")).unwrap();
        room.add_player(make_player("p2", "Older offline")).unwrap();
        room.add_player(make_player("p3", "Connected")).unwrap();
        room.mark_disconnected("p2");

        room.remove_player("p1");

        assert_eq!(room.host_id.as_deref(), Some("p3"));
    }

    #[test]
    fn test_non_host_disconnect_does_not_change_host() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "First")).unwrap();
        room.add_player(make_player("p2", "Second")).unwrap();

        // A non-host leaving must not move the host.
        room.remove_player("p2");
        assert_eq!(room.host_id.as_deref(), Some("p1"));
    }

    #[test]
    fn test_host_cleared_when_room_empties() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Only")).unwrap();
        room.remove_player("p1");
        assert_eq!(room.host_id, None, "Empty room has no host");
    }

    #[test]
    fn test_host_can_update_settings() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Host")).unwrap();

        let mut settings = RoomSettings::default();
        settings.fields.insert("physicsMode".to_string(), serde_json::json!("arcade"));

        assert!(room.update_settings("p1", settings.clone()).is_ok());
        assert_eq!(room.settings, settings);
        assert_eq!(room.settings.fields.get("physicsMode").unwrap(), "arcade");
    }

    #[test]
    fn test_non_host_settings_mutation_rejected_and_unchanged() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Host")).unwrap();
        room.add_player(make_player("p2", "Guest")).unwrap();

        let original = room.settings.clone();
        let mut attempted = RoomSettings::default();
        attempted.fields.insert("physicsMode".to_string(), serde_json::json!("arcade"));

        // Non-host mutation must be rejected and leave settings untouched.
        assert_eq!(room.update_settings("p2", attempted).unwrap_err(), RoomError::NotHost);
        assert_eq!(room.settings, original);
    }

    #[test]
    fn test_room_state_carries_host_and_settings() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Host")).unwrap();
        let mut settings = RoomSettings::default();
        settings.fields.insert("theme".to_string(), serde_json::json!("neon"));
        room.update_settings("p1", settings).unwrap();

        match room.build_room_state("p1") {
            ServerMessage::RoomState { host_id, local_player_id, settings, .. } => {
                assert_eq!(local_player_id.as_deref(), Some("p1"));
                assert_eq!(host_id.as_deref(), Some("p1"));
                assert_eq!(settings.version, crate::messages::ROOM_SETTINGS_VERSION);
                assert_eq!(settings.fields.get("theme").unwrap(), "neon");
            }
            _ => panic!("Expected room state"),
        }
    }

    // ── Motion control: host physics-mode policy + server enforcement ────────

    fn set_motion_control(room: &mut Room, mode: MotionControl) {
        room.settings.fields.insert(
            MOTION_CONTROL_SETTING.to_string(),
            serde_json::json!(mode.as_wire()),
        );
    }

    /// Two players (p1 host, p2 guest) each owning one die (d1 / d2).
    fn make_two_player_room_with_dice() -> Room {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Host")).unwrap();
        room.add_player(make_player("p2", "Guest")).unwrap();
        room.spawn_dice("p1", vec![("d1".to_string(), DiceType::D20)]).unwrap();
        room.spawn_dice("p2", vec![("d2".to_string(), DiceType::D6)]).unwrap();
        room
    }

    /// Like `make_two_player_room_with_dice`, but each die has a real physics body
    /// (`spawn_dice_with_physics`) so tests can assert the motion field actually
    /// moves the dice.
    fn make_two_player_room_with_physics_dice() -> Room {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Host")).unwrap();
        room.add_player(make_player("p2", "Guest")).unwrap();
        room.spawn_dice_with_physics("p1", vec![("d1".to_string(), DiceType::D20)]).unwrap();
        room.spawn_dice_with_physics("p2", vec![("d2".to_string(), DiceType::D6)]).unwrap();
        room
    }

    #[test]
    fn test_motion_control_defaults_to_own_dice() {
        let room = Room::new("test".to_string(), ArenaBounds::default());
        assert_eq!(room.motion_control(), MotionControl::OwnDice);
        assert_eq!(MotionControl::DEFAULT, MotionControl::OwnDice);
    }

    #[test]
    fn test_motion_control_reads_setting_and_falls_back() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        set_motion_control(&mut room, MotionControl::Off);
        assert_eq!(room.motion_control(), MotionControl::Off);
        set_motion_control(&mut room, MotionControl::Room);
        assert_eq!(room.motion_control(), MotionControl::Room);
        // Unknown/malformed value falls back to the default policy.
        room.settings.fields.insert(MOTION_CONTROL_SETTING.to_string(), serde_json::json!("bogus"));
        assert_eq!(room.motion_control(), MotionControl::DEFAULT);
    }

    #[test]
    fn test_motion_control_wire_roundtrip() {
        for mode in [MotionControl::Off, MotionControl::OwnDice, MotionControl::Room] {
            assert_eq!(MotionControl::from_wire(Some(mode.as_wire())), mode);
        }
    }

    #[test]
    fn test_can_apply_motion_off_denies_everyone() {
        let mut room = make_two_player_room_with_dice();
        set_motion_control(&mut room, MotionControl::Off);
        let own = &room.dice["d1"];
        let other = &room.dice["d2"];
        assert!(!room.can_apply_motion("p1", own));
        assert!(!room.can_apply_motion("p1", other));
    }

    #[test]
    fn test_can_apply_motion_own_dice_scopes_to_owner() {
        let mut room = make_two_player_room_with_dice();
        set_motion_control(&mut room, MotionControl::OwnDice);
        assert!(room.can_apply_motion("p1", &room.dice["d1"]));
        assert!(!room.can_apply_motion("p1", &room.dice["d2"]));
        assert!(room.can_apply_motion("p2", &room.dice["d2"]));
    }

    #[test]
    fn test_can_apply_motion_room_allows_any_die() {
        let mut room = make_two_player_room_with_dice();
        set_motion_control(&mut room, MotionControl::Room);
        assert!(room.can_apply_motion("p1", &room.dice["d1"]));
        assert!(room.can_apply_motion("p1", &room.dice["d2"]));
    }

    #[test]
    fn test_motion_field_off_is_rejected() {
        let mut room = make_two_player_room_with_dice();
        set_motion_control(&mut room, MotionControl::Off);
        assert_eq!(
            room.set_motion_field("p1", [1.0, 0.0, 0.0]).unwrap_err(),
            RoomError::MotionNotAllowed,
        );
    }

    #[test]
    fn test_motion_field_unknown_player() {
        let mut room = make_two_player_room_with_dice();
        set_motion_control(&mut room, MotionControl::Room);
        assert_eq!(
            room.set_motion_field("ghost", [1.0, 0.0, 0.0]).unwrap_err(),
            RoomError::PlayerNotFound,
        );
    }

    /// Closes the coverage gap the discrete path never had: a latched field
    /// actually MOVES the sender's own dice, and only those, under `own_dice`.
    #[test]
    fn test_motion_field_own_dice_moves_only_own() {
        let mut room = make_two_player_room_with_physics_dice();
        set_motion_control(&mut room, MotionControl::OwnDice);
        let d1 = room.dice["d1"].body_handle.unwrap();
        let d2 = room.dice["d2"].body_handle.unwrap();
        // Zero both bodies so spawn velocity doesn't confound the measurement.
        room.physics.set_linear_velocity(d1, [0.0, 0.0, 0.0]);
        room.physics.set_linear_velocity(d2, [0.0, 0.0, 0.0]);

        room.set_motion_field("p1", [500.0, 0.0, 0.0]).unwrap();
        room.apply_motion_forces();

        assert!(
            room.physics.get_linear_speed(d1) > 0.0,
            "p1's own die must be pushed by the field"
        );
        assert!(
            room.physics.get_linear_speed(d2) < 1e-6,
            "another player's die must be untouched under own_dice"
        );

        // Reverse the sender to prove the ownership boundary is per player, not a
        // one-off special case for p1.
        room.physics.set_linear_velocity(d1, [0.0, 0.0, 0.0]);
        room.physics.set_linear_velocity(d2, [0.0, 0.0, 0.0]);
        room.set_motion_field("p1", [0.0, 0.0, 0.0]).unwrap();
        room.set_motion_field("p2", [0.0, 0.0, 500.0]).unwrap();
        room.apply_motion_forces();

        assert!(
            room.physics.get_linear_speed(d1) < 1e-6,
            "p1's die must be untouched by p2's field"
        );
        assert!(
            room.physics.get_linear_speed(d2) > 0.0,
            "p2's own die must be pushed by p2's field"
        );
        assert!(room.is_simulating, "a live field wakes the room");
    }

    /// Under `room`, one player's field moves every die on the table.
    #[test]
    fn test_motion_field_room_moves_all_dice() {
        let mut room = make_two_player_room_with_physics_dice();
        set_motion_control(&mut room, MotionControl::Room);
        let d1 = room.dice["d1"].body_handle.unwrap();
        let d2 = room.dice["d2"].body_handle.unwrap();
        room.physics.set_linear_velocity(d1, [0.0, 0.0, 0.0]);
        room.physics.set_linear_velocity(d2, [0.0, 0.0, 0.0]);

        room.set_motion_field("p2", [0.0, 0.0, 500.0]).unwrap();
        room.apply_motion_forces();

        assert!(room.physics.get_linear_speed(d1) > 0.0);
        assert!(room.physics.get_linear_speed(d2) > 0.0);
    }

    /// A settled die is not eagerly invalidated merely because a persistent field
    /// exists. It re-enters the settle pipeline only after physics proves the field
    /// actually moved it beyond the normal knock threshold.
    #[test]
    fn test_motion_field_rewakes_settled_die_after_actual_motion() {
        let mut room = make_two_player_room_with_physics_dice();
        set_motion_control(&mut room, MotionControl::OwnDice);
        {
            let die = room.dice.get_mut("d1").unwrap();
            die.is_rolling = false;
            die.face_value = Some(3);
            die.rest_start_tick = None;
            die.settled_rotation = Some(die.rotation);
        }

        room.set_motion_field("p1", [2000.0, 0.0, 0.0]).unwrap();
        room.apply_motion_forces();

        assert!(
            !room.dice["d1"].is_rolling,
            "field presence alone must not churn a settled face"
        );
        assert_eq!(room.dice["d1"].face_value, Some(3));

        let knocked = room.wake_knocked_dice();

        assert!(
            knocked.iter().any(|(id, _)| id == "d1"),
            "real movement must knock the die awake"
        );
        assert!(
            room.dice["d1"].is_rolling,
            "field must re-wake a settled die"
        );
        assert!(
            room.dice["d1"].face_value.is_none(),
            "a re-woken die clears its face"
        );
    }

    /// A stale field (no update within `MOTION_FIELD_STALE_MS`) stops being applied,
    /// so dice settle if motion updates simply cease.
    #[test]
    fn test_motion_field_expires_when_stale() {
        let mut room = make_two_player_room_with_physics_dice();
        set_motion_control(&mut room, MotionControl::OwnDice);
        let d1 = room.dice["d1"].body_handle.unwrap();
        room.physics.set_linear_velocity(d1, [0.0, 0.0, 0.0]);

        room.set_motion_field("p1", [500.0, 0.0, 0.0]).unwrap();
        // Backdate the field past the staleness window.
        room.players.get_mut("p1").unwrap().motion_field_at =
            Some(Instant::now() - Duration::from_millis(MOTION_FIELD_STALE_MS + 50));

        room.apply_motion_forces();
        assert!(
            room.physics.get_linear_speed(d1) < 1e-6,
            "a stale field must not push dice"
        );
    }

    /// A gentle field that does not knock a settled die still needs the 60 Hz loop;
    /// clearing or staleness releases that liveness latch immediately.
    #[test]
    fn test_physics_tick_keeps_fresh_subthreshold_motion_field_alive_until_stopped() {
        let mut room = make_two_player_room_with_physics_dice();
        set_motion_control(&mut room, MotionControl::OwnDice);
        for die in room.dice.values_mut() {
            die.is_rolling = false;
            die.face_value = Some(1);
            die.settled_rotation = None;
        }

        room.set_motion_field("p1", [0.01, 0.0, 0.0]).unwrap();
        let (_, _, knocked) = room.physics_tick();
        assert!(knocked.is_empty(), "the gentle field stays below knock thresholds");
        assert!(room.is_simulating, "a fresh gentle field keeps the loop alive");
        let (_, _, knocked) = room.physics_tick();
        assert!(knocked.is_empty(), "the gentle field remains below knock thresholds");
        assert!(room.is_simulating, "the field remains active across ticks");

        room.set_motion_field("p1", [0.0, 0.0, 0.0]).unwrap();
        let (_, _, knocked) = room.physics_tick();
        assert!(knocked.is_empty(), "clearing does not knock a die awake");
        assert!(!room.is_simulating, "clearing the field releases the loop");

        room.set_motion_field("p1", [0.01, 0.0, 0.0]).unwrap();
        for die in room.dice.values() {
            let handle = die.body_handle.unwrap();
            room.physics.set_linear_velocity(handle, [0.0, 0.0, 0.0]);
            room.physics.set_angular_velocity(handle, [0.0, 0.0, 0.0]);
        }
        room.players.get_mut("p1").unwrap().motion_field_at =
            Some(Instant::now() - Duration::from_millis(MOTION_FIELD_STALE_MS + 1));
        let (_, _, knocked) = room.physics_tick();
        assert!(knocked.is_empty(), "a stale field cannot knock a die awake");
        assert!(!room.is_simulating, "a stale field releases the loop");
    }

    /// The field magnitude is clamped so a bad client cannot fling dice.
    #[test]
    fn test_motion_field_is_clamped() {
        let mut room = make_two_player_room_with_dice();
        set_motion_control(&mut room, MotionControl::OwnDice);
        room.set_motion_field("p1", [1.0e9, 0.0, 0.0]).unwrap();
        let f = room.players["p1"].motion_field;
        let mag = (f[0] * f[0] + f[1] * f[1] + f[2] * f[2]).sqrt();
        assert!(
            (mag - MOTION_FIELD_MAX_ACCEL).abs() < 1e-2,
            "field magnitude clamped to MOTION_FIELD_MAX_ACCEL, got {mag}"
        );
    }

    #[test]
    fn test_motion_angular_accel_spins_only_owners_dice() {
        let mut room = make_two_player_room_with_physics_dice();
        set_motion_control(&mut room, MotionControl::OwnDice);
        let d1 = room.dice["d1"].body_handle.unwrap();
        let d2 = room.dice["d2"].body_handle.unwrap();
        room.physics.set_angular_velocity(d1, [0.0, 0.0, 0.0]);
        room.physics.set_angular_velocity(d2, [0.0, 0.0, 0.0]);

        room.set_motion_field_with_angular(
            "p1", [0.0, 0.0, 0.0], [120.0, 0.0, 0.0],
        ).unwrap();
        room.apply_motion_forces();

        assert!(room.physics.get_angular_speed(d1) > 0.1);
        assert!(room.physics.get_angular_speed(d2) < 1e-6);
        assert!(room.is_simulating, "spin-only input wakes the room loop");
    }

    #[test]
    fn test_motion_angular_accel_is_clamped_and_caps_spin_speed() {
        let mut room = make_two_player_room_with_physics_dice();
        set_motion_control(&mut room, MotionControl::OwnDice);
        let d1 = room.dice["d1"].body_handle.unwrap();
        room.physics.set_angular_velocity(d1, [47.0, 0.0, 0.0]);

        room.set_motion_field_with_angular(
            "p1", [0.0, 0.0, 0.0], [1.0e9, 0.0, 0.0],
        ).unwrap();
        let angular = room.players["p1"].motion_angular_accel;
        assert!((angular[0] - MOTION_FIELD_MAX_ANGULAR_ACCEL).abs() < 1e-2);

        room.apply_motion_forces();
        assert!(
            room.physics.get_angular_speed(d1) <= MOTION_FIELD_MAX_ANGULAR_SPEED + 1e-4,
            "malicious input cannot exceed the device-motion spin ceiling"
        );
    }

    #[test]
    fn test_spin_only_field_liveness_and_knock_evidence() {
        let mut room = make_two_player_room_with_physics_dice();
        set_motion_control(&mut room, MotionControl::OwnDice);
        for die in room.dice.values_mut() {
            die.is_rolling = false;
            die.face_value = Some(1);
            die.settled_rotation = Some(die.rotation);
        }

        room.set_motion_field_with_angular(
            "p1", [0.0, 0.0, 0.0], [0.01, 0.0, 0.0],
        ).unwrap();
        let (_, _, knocked) = room.physics_tick();
        assert!(knocked.is_empty(), "field presence alone is not knock evidence");
        assert!(!room.dice["d1"].is_rolling);
        assert!(room.is_simulating, "fresh spin-only input keeps the loop alive");

        let d1 = room.dice["d1"].body_handle.unwrap();
        room.set_motion_field_with_angular(
            "p1", [0.0, 0.0, 0.0], [0.0, 0.0, 0.0],
        ).unwrap();
        let before_zero = room.physics.get_angular_velocity(d1).unwrap();
        room.apply_motion_forces();
        assert_eq!(
            room.physics.get_angular_velocity(d1).unwrap(),
            before_zero,
            "an explicit all-zero update must stop adding spin immediately"
        );
        let (_, _, knocked) = room.physics_tick();
        assert!(knocked.is_empty());
        assert!(!room.is_simulating, "explicit zero releases spin-only liveness");

        room.set_motion_field_with_angular(
            "p1", [0.0, 0.0, 0.0], [0.01, 0.0, 0.0],
        ).unwrap();
        room.players.get_mut("p1").unwrap().motion_field_at =
            Some(Instant::now() - Duration::from_millis(MOTION_FIELD_STALE_MS + 1));
        let before_stale = room.physics.get_angular_velocity(d1).unwrap();
        room.apply_motion_forces();
        assert_eq!(
            room.physics.get_angular_velocity(d1).unwrap(),
            before_stale,
            "a backdated angular field must not add spin"
        );
        let (_, _, knocked) = room.physics_tick();
        assert!(knocked.is_empty());
        assert!(!room.is_simulating, "stale angular input releases spin-only liveness");

        room.set_motion_field_with_angular(
            "p1", [0.0, 0.0, 0.0], [MOTION_FIELD_MAX_ANGULAR_ACCEL, 0.0, 0.0],
        ).unwrap();
        for _ in 0..7 {
            room.apply_motion_forces();
        }
        assert!(!room.dice["d1"].is_rolling);
        let knocked = room.wake_knocked_dice();
        assert!(knocked.iter().any(|(id, _)| id == "d1"));
        assert!(room.dice["d1"].is_rolling);
    }

    // ── Delegated roller: host-granted control of every die (#73) ────────────

    fn set_roller(room: &mut Room, player_id: Option<&str>) {
        match player_id {
            Some(id) => {
                room.settings.fields
                    .insert(ROLLER_SETTING.to_string(), serde_json::json!(id));
            }
            None => {
                room.settings.fields.remove(ROLLER_SETTING);
            }
        }
    }

    #[test]
    fn test_roller_none_by_default() {
        let room = make_two_player_room_with_dice();
        assert_eq!(room.roller_id(), None);
        assert!(!room.is_roller("p1"));
    }

    #[test]
    fn test_roller_reads_setting_and_requires_presence() {
        let mut room = make_two_player_room_with_dice();
        set_roller(&mut room, Some("p2"));
        assert_eq!(room.roller_id(), Some("p2"));
        assert!(room.is_roller("p2"));
        assert!(!room.is_roller("p1"));
        // An id for nobody in the room grants control to no one.
        set_roller(&mut room, Some("ghost"));
        assert_eq!(room.roller_id(), None);
    }

    #[test]
    fn test_roller_can_apply_motion_to_all_under_own_dice() {
        let mut room = make_two_player_room_with_dice();
        set_motion_control(&mut room, MotionControl::OwnDice);
        set_roller(&mut room, Some("p2"));
        // p2 is the roller: controls every die, including p1's.
        assert!(room.can_apply_motion("p2", &room.dice["d1"]));
        assert!(room.can_apply_motion("p2", &room.dice["d2"]));
        // p1 is not the roller: still scoped to their own dice (additive).
        assert!(room.can_apply_motion("p1", &room.dice["d1"]));
        assert!(!room.can_apply_motion("p1", &room.dice["d2"]));
    }

    #[test]
    fn test_roller_motion_still_blocked_when_off() {
        let mut room = make_two_player_room_with_dice();
        set_motion_control(&mut room, MotionControl::Off);
        set_roller(&mut room, Some("p2"));
        assert!(!room.can_apply_motion("p2", &room.dice["d1"]));
        assert_eq!(
            room.set_motion_field("p2", [1.0, 0.0, 0.0]).unwrap_err(),
            RoomError::MotionNotAllowed,
        );
    }

    #[test]
    fn test_roller_motion_field_moves_all_under_own_dice() {
        let mut room = make_two_player_room_with_physics_dice();
        set_motion_control(&mut room, MotionControl::OwnDice);
        set_roller(&mut room, Some("p2"));
        let d1 = room.dice["d1"].body_handle.unwrap();
        let d2 = room.dice["d2"].body_handle.unwrap();
        room.physics.set_linear_velocity(d1, [0.0, 0.0, 0.0]);
        room.physics.set_linear_velocity(d2, [0.0, 0.0, 0.0]);

        // p2 is the roller: their field moves every die, including p1's.
        room.set_motion_field("p2", [0.0, 0.0, 500.0]).unwrap();
        room.apply_motion_forces();

        assert!(room.physics.get_linear_speed(d1) > 0.0);
        assert!(room.physics.get_linear_speed(d2) > 0.0);
    }

    #[test]
    fn test_roller_can_drag_another_players_die() {
        let mut room = make_two_player_room_with_dice();
        set_roller(&mut room, Some("p2"));
        // p2 drags p1's die d1 — allowed because p2 holds the roller role.
        assert!(room.start_drag("p2", "d1", [0.0; 3], [0.0; 3]).is_ok());
        assert!(room.dice["d1"].drag_state.is_some());
    }

    #[test]
    fn test_non_roller_cannot_drag_another_players_die() {
        let mut room = make_two_player_room_with_dice();
        // No roller assigned: p2 cannot drag p1's die.
        assert_eq!(
            room.start_drag("p2", "d1", [0.0; 3], [0.0; 3]).unwrap_err(),
            RoomError::NotOwner,
        );
    }

    #[test]
    fn test_revoking_roller_restores_normal_policy() {
        let mut room = make_two_player_room_with_dice();
        set_motion_control(&mut room, MotionControl::OwnDice);
        set_roller(&mut room, Some("p2"));
        assert!(room.start_drag("p2", "d1", [0.0; 3], [0.0; 3]).is_ok());
        room.end_drag("p2", "d1", &[]).unwrap();
        // Host revokes the role.
        set_roller(&mut room, None);
        assert_eq!(room.roller_id(), None);
        // p2 can no longer control p1's die by drag or motion.
        assert_eq!(
            room.start_drag("p2", "d1", [0.0; 3], [0.0; 3]).unwrap_err(),
            RoomError::NotOwner,
        );
        assert!(!room.can_apply_motion("p2", &room.dice["d1"]));
    }

    #[test]
    fn test_roller_role_holds_through_disconnect_grace() {
        let mut room = make_two_player_room_with_dice();
        set_roller(&mut room, Some("p2"));
        // p2 drops but their seat is held for the reconnect grace window.
        room.mark_disconnected("p2");
        assert!(room.is_roller("p2"), "roller held while seat survives grace");
        assert!(room.start_drag("p2", "d1", [0.0; 3], [0.0; 3]).is_ok());
    }

    #[test]
    fn test_roller_role_reverts_when_seat_removed() {
        let mut room = make_two_player_room_with_dice();
        set_roller(&mut room, Some("p2"));
        // Seat finally removed (grace expired / left): the role auto-reverts.
        room.remove_player("p2");
        assert_eq!(room.roller_id(), None);
        assert!(!room.is_roller("p2"));
    }

    #[test]
    fn test_non_host_cannot_assign_roller() {
        let mut room = make_two_player_room_with_dice();
        let mut settings = room.settings.clone();
        settings.fields.insert(ROLLER_SETTING.to_string(), serde_json::json!("p2"));
        // p2 (guest) cannot mutate settings to make themselves the roller.
        assert_eq!(
            room.update_settings("p2", settings).unwrap_err(),
            RoomError::NotHost,
        );
        assert_eq!(room.roller_id(), None);
    }

    #[test]
    fn test_host_can_assign_roller_via_settings() {
        let mut room = make_two_player_room_with_dice();
        let mut settings = room.settings.clone();
        settings.fields.insert(ROLLER_SETTING.to_string(), serde_json::json!("p2"));
        room.update_settings("p1", settings).unwrap();
        assert!(room.is_roller("p2"));
    }

    // ── Room theme: host-only shared visual theme id (#75) ───────────────────

    #[test]
    fn test_theme_id_none_by_default() {
        let room = Room::new("test".to_string(), ArenaBounds::default());
        assert_eq!(room.theme_id(), None);
    }

    #[test]
    fn test_host_can_set_room_theme() {
        let mut room = make_two_player_room_with_dice();
        let mut settings = room.settings.clone();
        settings
            .fields
            .insert(THEME_SETTING.to_string(), serde_json::json!("neon-cyber-city"));
        room.update_settings("p1", settings).unwrap();
        assert_eq!(room.theme_id(), Some("neon-cyber-city"));
    }

    #[test]
    fn test_non_host_cannot_set_room_theme() {
        let mut room = make_two_player_room_with_dice();
        let mut settings = room.settings.clone();
        settings
            .fields
            .insert(THEME_SETTING.to_string(), serde_json::json!("neon-cyber-city"));
        // p2 (guest) cannot change the room's shared theme.
        assert_eq!(
            room.update_settings("p2", settings).unwrap_err(),
            RoomError::NotHost,
        );
        assert_eq!(room.theme_id(), None);
    }

    #[test]
    fn test_room_theme_is_opaque_to_server() {
        // The server does not know the theme catalog: any non-empty string is
        // stored and round-trips. Validation / fallback for unknown ids is the
        // client's job (resolved against its theme registry).
        let mut room = make_two_player_room_with_dice();
        let mut settings = room.settings.clone();
        settings
            .fields
            .insert(THEME_SETTING.to_string(), serde_json::json!("totally-made-up"));
        room.update_settings("p1", settings).unwrap();
        assert_eq!(room.theme_id(), Some("totally-made-up"));
    }

    #[test]
    fn test_room_theme_empty_string_is_none() {
        let mut room = make_two_player_room_with_dice();
        let mut settings = room.settings.clone();
        settings
            .fields
            .insert(THEME_SETTING.to_string(), serde_json::json!(""));
        room.update_settings("p1", settings).unwrap();
        assert_eq!(room.theme_id(), None);
    }

    #[test]
    #[allow(clippy::float_cmp)]
    fn test_clamp_impulse_preserves_small_and_scales_large() {
        // Within bounds: unchanged.
        assert_eq!(clamp_impulse([1.0, 2.0, 2.0], 30.0), [1.0, 2.0, 2.0]);
        // Zero vector: unchanged (no divide-by-zero).
        assert_eq!(clamp_impulse([0.0, 0.0, 0.0], 30.0), [0.0, 0.0, 0.0]);
        // Over the cap: scaled to exactly the max magnitude, direction preserved.
        let clamped = clamp_impulse([100.0, 0.0, 0.0], 30.0);
        assert!((clamped[0] - 30.0).abs() < 1e-4);
        assert_eq!(clamped[1], 0.0);
        assert_eq!(clamped[2], 0.0);
    }

    // ── Room lifecycle: player cap, grace rejoin, host reclaim ───────────────

    fn make_sender() -> crate::sink::testing::TestSink {
        let (tx, _rx) = mpsc::unbounded_channel();
        tx
    }

    fn set_player_cap(room: &mut Room, cap: u64) {
        // Cap is a host-configurable room setting; write it directly for tests.
        room.settings.fields.insert(PLAYER_CAP_SETTING.to_string(), serde_json::json!(cap));
    }

    #[test]
    fn test_player_cap_defaults_to_max() {
        let room = Room::new("test".to_string(), ArenaBounds::default());
        assert_eq!(room.player_cap(), MAX_PLAYERS);
    }

    #[test]
    fn test_player_cap_reads_and_clamps_setting() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        set_player_cap(&mut room, 3);
        assert_eq!(room.player_cap(), 3);
        // Below range clamps up to 1.
        set_player_cap(&mut room, 0);
        assert_eq!(room.player_cap(), 1);
        // Above MAX clamps down.
        set_player_cap(&mut room, 999);
        assert_eq!(room.player_cap(), MAX_PLAYERS);
    }

    #[test]
    fn test_join_enforces_configurable_cap() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        set_player_cap(&mut room, 2);

        assert!(room.join("p1".into(), "Alice".into(), "#FFF".into(), make_sender(), None, None).is_ok());
        assert!(room.join("p2".into(), "Bob".into(), "#FFF".into(), make_sender(), None, None).is_ok());
        assert!(room.is_full());

        let third = room.join("p3".into(), "Carol".into(), "#FFF".into(), make_sender(), None, None);
        assert_eq!(third.unwrap_err(), RoomError::RoomFull);
    }

    #[test]
    fn test_held_seat_counts_toward_cap() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        set_player_cap(&mut room, 1);
        room.join("p1".into(), "Alice".into(), "#FFF".into(), make_sender(), Some("tok1"), None).unwrap();
        // p1 drops but holds the seat during grace — room stays full.
        room.mark_disconnected("p1");
        assert!(room.is_full(), "A grace-held seat still counts against the cap");
        let other = room.join("p2".into(), "Bob".into(), "#FFF".into(), make_sender(), None, None);
        assert_eq!(other.unwrap_err(), RoomError::RoomFull);
    }

    #[test]
    fn test_rejoin_within_grace_preserves_identity_and_dice() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        let result = room
            .join("p1".into(), "Alice".into(), "#AABBCC".into(), make_sender(), Some("tok1"), None)
            .unwrap();
        assert!(!result.reconnected);
        room.spawn_dice("p1", vec![("d1".to_string(), DiceType::D20)]).unwrap();

        // Drop the connection — seat + dice held for the grace window.
        room.mark_disconnected("p1");
        assert_eq!(room.dice_count(), 1, "Dice are retained during grace");
        assert!(!room.players.get("p1").unwrap().connected);

        // Rejoin within grace with the same token — identity reclaimed.
        let rejoin = room
            .join("brand-new-id".into(), "Changed".into(), "#000000".into(), make_sender(), Some("tok1"), None)
            .unwrap();
        assert!(rejoin.reconnected, "Same token within grace reclaims the seat");
        assert_eq!(rejoin.player_id, "p1", "Reclaims the original player id");
        assert_eq!(room.player_count(), 1, "No duplicate seat is created");
        assert_eq!(room.dice_count(), 1, "Dice ownership is preserved");
        assert!(room.dice.get("d1").unwrap().owner_id == "p1");

        let player = room.players.get("p1").unwrap();
        assert!(player.connected);
        assert_eq!(player.display_name, "Alice", "Original name is preserved");
        assert_eq!(player.color, "#AABBCC", "Original color is preserved");
    }

    #[test]
    fn test_rejoin_after_grace_is_a_new_player() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.join("p1".into(), "Alice".into(), "#FFF".into(), make_sender(), Some("tok1"), None).unwrap();
        room.spawn_dice("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        room.mark_disconnected("p1");

        // Grace elapses (zero window forces immediate expiry).
        let expiry = room.expire_grace_players(Duration::ZERO);
        assert_eq!(expiry.removed_players, vec!["p1".to_string()]);
        assert_eq!(expiry.removed_dice, vec!["d1".to_string()]);
        assert_eq!(room.player_count(), 0);
        assert_eq!(room.dice_count(), 0);

        // Rejoin with the same token now seats a brand-new player.
        let rejoin = room
            .join("p2".into(), "Alice".into(), "#FFF".into(), make_sender(), Some("tok1"), None)
            .unwrap();
        assert!(!rejoin.reconnected, "After grace, the token no longer matches a held seat");
        assert_eq!(rejoin.player_id, "p2");
    }

    #[test]
    fn test_expire_respects_grace_window() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.join("p1".into(), "Alice".into(), "#FFF".into(), make_sender(), Some("tok1"), None).unwrap();
        room.mark_disconnected("p1");

        // A generous window means the just-dropped player is NOT expired.
        let expiry = room.expire_grace_players(Duration::from_secs(3600));
        assert!(expiry.removed_players.is_empty());
        assert_eq!(room.player_count(), 1);
    }

    #[test]
    fn test_expire_keeps_connected_players() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.join("p1".into(), "Alice".into(), "#FFF".into(), make_sender(), None, None).unwrap();
        room.join("p2".into(), "Bob".into(), "#FFF".into(), make_sender(), Some("tok2"), None).unwrap();
        room.mark_disconnected("p2");

        let expiry = room.expire_grace_players(Duration::ZERO);
        assert_eq!(expiry.removed_players, vec!["p2".to_string()]);
        assert!(room.players.contains_key("p1"), "Connected player is untouched");
        assert_eq!(room.host_id.as_deref(), Some("p1"), "Non-host expiry leaves host unchanged");
    }

    #[test]
    fn test_host_reclaimed_on_rejoin_when_sole_occupant() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.join("p1".into(), "Host".into(), "#FFF".into(), make_sender(), Some("tok1"), None).unwrap();
        assert!(room.is_host("p1"));

        // Sole occupant drops — nobody to hand host to, so the seat keeps it.
        let outcome = room.mark_disconnected("p1");
        assert_eq!(outcome.new_host, None, "No transfer when alone");
        assert_eq!(room.host_id.as_deref(), Some("p1"));

        // Rejoin within grace — host is reclaimed.
        let rejoin = room
            .join("new".into(), "Host".into(), "#FFF".into(), make_sender(), Some("tok1"), None)
            .unwrap();
        assert!(rejoin.reconnected);
        assert!(room.is_host("p1"), "Returning sole host reclaims host status");
    }

    #[test]
    fn test_host_transfers_on_disconnect_and_is_not_reclaimed() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.join("p1".into(), "Host".into(), "#FFF".into(), make_sender(), Some("tok1"), None).unwrap();
        room.join("p2".into(), "Guest".into(), "#FFF".into(), make_sender(), None, None).unwrap();
        assert!(room.is_host("p1"));

        // Host drops while a connected player remains — host transfers to p2.
        let outcome = room.mark_disconnected("p1");
        assert_eq!(outcome.new_host.as_deref(), Some("p2"));
        assert!(room.is_host("p2"));

        // Original host rejoins within grace — the active host (p2) keeps it;
        // no host thrash.
        let rejoin = room
            .join("new".into(), "Host".into(), "#FFF".into(), make_sender(), Some("tok1"), None)
            .unwrap();
        assert!(rejoin.reconnected);
        assert!(room.is_host("p2"), "An active host is not usurped by a returning player");
        assert!(!room.is_host("p1"));
    }

    #[test]
    fn authenticated_reconnect_requires_same_user_and_bearer() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.join(
            "p1".into(),
            "Alice".into(),
            "#FFF".into(),
            make_sender(),
            Some("secret-token"),
            Some("user-a".into()),
        ).unwrap();
        room.mark_disconnected("p1");

        let guest = room.join(
            "guest".into(), "Guest".into(), "#FFF".into(), make_sender(),
            Some("secret-token"), None,
        );
        assert_eq!(guest.unwrap_err(), RoomError::ReconnectUnauthorized);
        let other = room.join(
            "other".into(), "Other".into(), "#FFF".into(), make_sender(),
            Some("secret-token"), Some("user-b".into()),
        );
        assert_eq!(other.unwrap_err(), RoomError::ReconnectUnauthorized);

        let same = room.join(
            "new".into(), "Alice".into(), "#FFF".into(), make_sender(),
            Some("secret-token"), Some("user-a".into()),
        ).unwrap();
        assert!(same.reconnected);
        assert_eq!(same.player_id, "p1");
    }

    #[test]
    fn guest_reconnect_remains_bearer_only() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.join(
            "p1".into(), "Guest".into(), "#FFF".into(), make_sender(),
            Some("secret-token"), None,
        ).unwrap();
        room.mark_disconnected("p1");
        let result = room.join(
            "new".into(), "Guest".into(), "#FFF".into(), make_sender(),
            Some("secret-token"), None,
        ).unwrap();
        assert!(result.reconnected);
    }

    #[test]
    fn host_removal_is_authorized_and_frees_seat_dice_and_token() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.join("p1".into(), "Host".into(), "#FFF".into(), make_sender(), None, None).unwrap();
        room.join("p2".into(), "Guest".into(), "#FFF".into(), make_sender(), Some("tok2"), None).unwrap();
        room.spawn_dice("p2", vec![("d2".to_string(), DiceType::D6)]).unwrap();

        assert_eq!(
            room.remove_player_by_host("p2", "p1").unwrap_err(),
            RoomError::NotHost,
        );
        assert_eq!(
            room.remove_player_by_host("p1", "p1").unwrap_err(),
            RoomError::CannotRemoveSelf,
        );
        assert_eq!(
            room.remove_player_by_host("p1", "missing").unwrap_err(),
            RoomError::PlayerNotFound,
        );

        assert_eq!(room.remove_player_by_host("p1", "p2").unwrap(), vec!["d2"]);
        assert!(!room.players.contains_key("p2"));
        assert!(!room.dice.contains_key("d2"));
        let fresh = room.join(
            "p3".into(), "Guest".into(), "#FFF".into(), make_sender(), Some("tok2"), None,
        ).unwrap();
        assert!(!fresh.reconnected, "removed credentials cannot reclaim the deleted seat");
    }

    #[test]
    fn test_settled_die_included_in_snapshot_after_displacement() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        let p1 = make_player("p1", "Alice");
        let p2 = make_player("p2", "Bob");
        room.add_player(p1).unwrap();
        room.add_player(p2).unwrap();

        // Spawn p2's die with physics (starts settled)
        room.spawn_dice_with_physics("p2", vec![("d2".to_string(), DiceType::D6)]).unwrap();

        // Manually apply velocity to d2's rigid body to simulate collision displacement
        if let Some(handle) = room.dice.get("d2").unwrap().body_handle {
            room.physics.set_linear_velocity(handle, [10.0, 0.0, 0.0]);
        }

        // Step physics so position updates
        let (snapshot, _, _) = room.physics_tick();

        // d2 should be in the snapshot even though it's not rolling (it moved)
        assert!(snapshot.is_some(), "Snapshot should be generated for displaced die");
        if let Some(ServerMessage::PhysicsSnapshot { dice, .. }) = snapshot {
            let d2_in_snapshot = dice.iter().any(|d| d.id == "d2");
            assert!(d2_in_snapshot, "Displaced settled die should be in snapshot");
        }
    }

    #[test]
    fn test_drag_moves_die_toward_target() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Test")).unwrap();
        room.spawn_dice_with_physics("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();

        let initial_pos = room.dice.get("d1").unwrap().position;
        let target = [initial_pos[0] + 3.0, 2.0, initial_pos[2]];

        room.start_drag("p1", "d1", [0.0; 3], target).unwrap();

        // Run a few physics ticks
        for _ in 0..10 {
            room.physics_tick();
        }

        let new_pos = room.dice.get("d1").unwrap().position;
        // Die should have moved toward the target (X increased)
        assert!(new_pos[0] > initial_pos[0], "Die should move toward drag target");
    }

    // ── Public room browser: visibility, naming, listing (#79) ──────────────

    fn set_field(room: &mut Room, key: &str, value: serde_json::Value) {
        room.settings.fields.insert(key.to_string(), value);
    }

    #[test]
    fn test_room_unlisted_by_default() {
        let room = Room::new("test".to_string(), ArenaBounds::default());
        assert!(!room.is_public(), "Rooms must be unlisted (private) by default");
        assert!(room.public_listing().is_none(), "Unlisted rooms produce no listing");
    }

    #[test]
    fn test_room_public_when_host_opts_in() {
        let mut room = Room::new("abc123".to_string(), ArenaBounds::default());
        set_field(&mut room, VISIBILITY_SETTING, serde_json::json!("public"));
        assert!(room.is_public());
        let listing = room.public_listing().expect("Public room yields a listing");
        assert_eq!(listing.room_id, "abc123");
        assert_eq!(listing.player_count, 0);
        assert_eq!(listing.name, None, "No name set falls back to None");
        assert_eq!(listing.theme_id, None);
    }

    #[test]
    fn test_unknown_visibility_value_is_unlisted() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        set_field(&mut room, VISIBILITY_SETTING, serde_json::json!("secret"));
        assert!(!room.is_public(), "Unknown visibility values stay unlisted");
    }

    #[test]
    fn test_listing_reflects_player_count_name_and_theme() {
        let mut room = Room::new("room42".to_string(), ArenaBounds::default());
        set_field(&mut room, VISIBILITY_SETTING, serde_json::json!("public"));
        set_field(&mut room, ROOM_NAME_SETTING, serde_json::json!("  Taco Tuesday  "));
        set_field(&mut room, THEME_SETTING, serde_json::json!("neon"));
        room.add_player(make_player("p1", "Alice")).unwrap();
        room.add_player(make_player("p2", "Bob")).unwrap();

        let listing = room.public_listing().unwrap();
        assert_eq!(listing.player_count, 2, "Count reflects current room state");
        assert_eq!(listing.name.as_deref(), Some("Taco Tuesday"), "Name is trimmed");
        assert_eq!(listing.theme_id.as_deref(), Some("neon"));
    }

    #[test]
    fn test_room_name_sanitized_and_capped() {
        // Control characters become spaces, runs collapse, length is capped.
        let dirty = "Bad\nName\t\tWith   Control\u{0007}Chars And A Very Long Tail Beyond Forty";
        let clean = sanitize_room_name(dirty);
        assert!(clean.chars().count() <= ROOM_NAME_MAX_LEN);
        assert!(!clean.contains('\n') && !clean.contains('\t') && !clean.contains('\u{0007}'));
        assert!(!clean.contains("  "), "No double spaces after collapse");
    }

    #[test]
    fn test_blank_room_name_yields_none() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        set_field(&mut room, VISIBILITY_SETTING, serde_json::json!("public"));
        set_field(&mut room, ROOM_NAME_SETTING, serde_json::json!("   \t  "));
        assert_eq!(room.room_name(), None, "Whitespace-only name sanitizes to None");
    }
}

#[cfg(test)]
mod physics_cleanup_tests {
    use super::*;
    use crate::sink::testing as mpsc;

    fn make_player(id: &str, name: &str) -> Player {
        let (tx, _rx) = mpsc::unbounded_channel();
        Player::new(id.to_string(), name.to_string(), "#FFF".to_string(), tx)
    }

    #[test]
    fn test_remove_dice_removes_physics_body() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();

        // PhysicsWorld starts with 6 fixed bodies (ground + ceiling + 4 walls)
        let baseline = room.physics.body_count();

        room.spawn_dice_with_physics("p1", vec![
            ("d1".to_string(), DiceType::D6),
            ("d2".to_string(), DiceType::D20),
        ]).unwrap();

        assert_eq!(room.physics.body_count(), baseline + 2, "Two physics bodies should be added on spawn");

        let removed = room.remove_dice("p1", &["d1".to_string(), "d2".to_string()]);
        assert_eq!(removed.len(), 2);
        assert_eq!(room.physics.body_count(), baseline, "Physics bodies should be removed when dice are removed");
    }

    #[test]
    fn test_remove_player_removes_physics_bodies() {
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();
        room.add_player(make_player("p2", "Frodo")).unwrap();

        let baseline = room.physics.body_count();

        room.spawn_dice_with_physics("p1", vec![
            ("d1".to_string(), DiceType::D6),
            ("d2".to_string(), DiceType::D6),
        ]).unwrap();
        room.spawn_dice_with_physics("p2", vec![
            ("d3".to_string(), DiceType::D6),
        ]).unwrap();

        assert_eq!(room.physics.body_count(), baseline + 3, "Three physics bodies should be added on spawn");

        // Remove p1 — should remove only p1's 2 dice physics bodies
        let removed = room.remove_player("p1");
        assert_eq!(removed.len(), 2);
        assert_eq!(room.physics.body_count(), baseline + 1, "Only p1's physics bodies should be removed");

        // Remove p2 — should remove p2's 1 die physics body
        let removed = room.remove_player("p2");
        assert_eq!(removed.len(), 1);
        assert_eq!(room.physics.body_count(), baseline, "All player physics bodies should be removed");
    }

    #[test]
    fn test_remove_dice_no_body_handle_is_noop() {
        // Dice without physics bodies (body_handle: None) should not crash on remove
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(make_player("p1", "Gandalf")).unwrap();

        let baseline = room.physics.body_count();

        // spawn_dice (not _with_physics) creates dice with body_handle: None
        room.spawn_dice("p1", vec![("d1".to_string(), DiceType::D6)]).unwrap();
        assert_eq!(room.physics.body_count(), baseline, "No physics body for dice without handles");

        let removed = room.remove_dice("p1", &["d1".to_string()]);
        assert_eq!(removed.len(), 1);
        assert_eq!(room.physics.body_count(), baseline, "Body count unchanged when removing physics-less die");
    }
}

/// Tests for the private physics_tick helpers: apply_drag_forces, clamp_velocities,
/// build_physics_snapshot, and check_settled_dice.
///
/// Private methods are tested through their observable effects since Rust does not allow
/// direct calls to private methods from external modules — but within the same crate's
/// `#[cfg(test)]` block, all items are accessible.
#[cfg(test)]
mod physics_tick_helper_tests {
    use super::*;
    use crate::sink::testing as mpsc;

    fn make_room_with_player_and_die(die_id: &str) -> Room {
        let (tx, _rx) = mpsc::unbounded_channel();
        let player = Player::new("p1".to_string(), "Test".to_string(), "#FFF".to_string(), tx);
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(player).unwrap();
        room.spawn_dice_with_physics("p1", vec![(die_id.to_string(), DiceType::D6)]).unwrap();
        // Hand back an IDLE die (as if it had already settled) so state-specific
        // tests start from rest. Spawn now marks new dice rolling + wakes the sim so
        // they fall on their own; that behavior is covered directly by
        // `spawned_die_wakes_sim_and_falls_without_interaction`.
        if let Some(die) = room.dice.get_mut(die_id) {
            die.is_rolling = false;
        }
        room.is_simulating = false;
        room
    }

    /// Deterministic sibling of [`make_room_with_player_and_die`]: spawns the die
    /// at an explicit position and orientation instead of the RNG-jittered drop
    /// grid plus random spawn rotation (both draw from `thread_rng`).
    ///
    /// Use this for any test whose outcome depends on *where* the die ends up —
    /// distance to a wall, rest pose, face value. The die is handed back active
    /// (`is_rolling`, `is_simulating`) so it falls and settles through the normal
    /// pipeline. See issue #205 for the flake this exists to prevent.
    fn make_room_with_die_at(die_id: &str, position: [f32; 3], rotation: [f32; 4]) -> Room {
        let (tx, _rx) = mpsc::unbounded_channel();
        let player = Player::new("p1".to_string(), "Test".to_string(), "#FFF".to_string(), tx);
        let mut room = Room::new("test".to_string(), ArenaBounds::default());
        room.add_player(player).unwrap();
        room.spawn_dice_with_physics(
            "p1",
            vec![DiceSpawnRequest {
                id: die_id.to_string(),
                dice_type: DiceType::D6,
                presentation: None,
                position: Some(position),
                rotation: Some(rotation),
            }],
        )
        .unwrap();
        room
    }

    // ── apply_drag_forces ────────────────────────────────────────────────────

    /// Dragging a die should set a velocity toward the target position.
    #[test]
    fn test_apply_drag_forces_sets_velocity_toward_target() {
        let mut room = make_room_with_player_and_die("d1");
        let initial_pos = room.dice.get("d1").unwrap().position;
        let target = [initial_pos[0] + 5.0, initial_pos[1], initial_pos[2]];

        room.start_drag("p1", "d1", [0.0; 3], target).unwrap();
        room.apply_drag_forces();

        // Verify the physics body now has a nonzero linear velocity in +X direction
        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();
        let speed = room.physics.get_linear_speed(handle);
        assert!(speed > 0.0, "Drag should set a nonzero velocity; got {speed}");
    }

    /// Die with no drag state should not acquire velocity from apply_drag_forces.
    #[test]
    fn test_apply_drag_forces_ignores_non_dragged_dice() {
        let mut room = make_room_with_player_and_die("d1");
        // Die is not being dragged — velocity should remain zero
        room.apply_drag_forces();

        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();
        let speed = room.physics.get_linear_speed(handle);
        assert_eq!(speed, 0.0, "Non-dragged die should not get velocity from drag forces");
    }

    // ── clamp_velocities ─────────────────────────────────────────────────────

    /// A body exceeding MAX_DICE_VELOCITY should be clamped down to it.
    #[test]
    fn test_clamp_velocities_reduces_overspeeding_die() {
        let mut room = make_room_with_player_and_die("d1");
        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();

        // Set velocity well above the cap
        let excessive = MAX_DICE_VELOCITY * 2.0;
        room.physics.set_linear_velocity(handle, [excessive, 0.0, 0.0]);

        room.clamp_velocities();

        let speed = room.physics.get_linear_speed(handle);
        assert!(
            speed <= MAX_DICE_VELOCITY + f32::EPSILON,
            "Velocity should be clamped to MAX_DICE_VELOCITY ({MAX_DICE_VELOCITY}), got {speed}"
        );
    }

    /// A body within velocity limits should not be modified by clamp_velocities.
    #[test]
    fn test_clamp_velocities_leaves_slow_die_unchanged() {
        let mut room = make_room_with_player_and_die("d1");
        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();

        let slow_speed = MAX_DICE_VELOCITY * 0.5;
        room.physics.set_linear_velocity(handle, [slow_speed, 0.0, 0.0]);
        room.clamp_velocities();

        let speed = room.physics.get_linear_speed(handle);
        // Should be approximately the same (within floating-point tolerance)
        assert!(
            (speed - slow_speed).abs() < 0.01,
            "Slow die speed should be unchanged; expected ~{slow_speed}, got {speed}"
        );
    }

    // ── build_physics_snapshot ───────────────────────────────────────────────

    /// A rolling die should always appear in the snapshot.
    #[test]
    fn test_build_physics_snapshot_includes_rolling_die() {
        let mut room = make_room_with_player_and_die("d1");
        room.roll_player_dice("p1", None); // marks die as is_rolling = true
        room.tick_count = 1;

        let snapshot = room.build_physics_snapshot();
        assert!(snapshot.is_some(), "Rolling die should produce a snapshot");
        if let Some(ServerMessage::PhysicsSnapshot { dice, tick }) = snapshot {
            assert_eq!(tick, 1);
            assert!(dice.iter().any(|d| d.id == "d1"), "Rolling die must be in snapshot");
        }
    }

    /// A die that has not moved should not appear in the snapshot (no wasted bandwidth).
    #[test]
    fn test_build_physics_snapshot_excludes_stationary_non_rolling_die() {
        let mut room = make_room_with_player_and_die("d1");
        // Die is not rolling, not dragged, and hasn't moved from its spawn position
        // (last_snapshot_position == position)
        let snapshot = room.build_physics_snapshot();
        assert!(
            snapshot.is_none(),
            "Stationary non-rolling die should not produce a snapshot"
        );
    }

    /// A displaced die (not rolling but moved > 1cm) should be included.
    #[test]
    fn test_build_physics_snapshot_includes_displaced_settled_die() {
        let mut room = make_room_with_player_and_die("d1");
        // Teleport the die's cached position away from last_snapshot_position
        let die = room.dice.get_mut("d1").unwrap();
        die.position = [die.last_snapshot_position[0] + 0.5, die.last_snapshot_position[1], die.last_snapshot_position[2]];

        let snapshot = room.build_physics_snapshot();
        assert!(snapshot.is_some(), "Displaced die should produce a snapshot");
    }

    // ── check_settled_dice ───────────────────────────────────────────────────

    /// A die that is not rolling should not be reported as newly settled.
    #[test]
    fn test_check_settled_dice_ignores_non_rolling_die() {
        let mut room = make_room_with_player_and_die("d1");
        // Die starts with is_rolling = false (just spawned, not rolled)
        let settled = room.check_settled_dice();
        assert!(settled.is_empty(), "Non-rolling die should not be reported as settled");
    }

    /// A rolling die that is still moving should not be settled, and its rest timer
    /// should be reset (None after check).
    #[test]
    fn test_check_settled_dice_resets_rest_timer_when_moving() {
        let mut room = make_room_with_player_and_die("d1");
        room.roll_player_dice("p1", None);

        // Give it a nonzero velocity so it is definitely not at rest
        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();
        room.physics.set_linear_velocity(handle, [10.0, 5.0, 3.0]);

        // Manually set a stale rest_start_tick (as if it had been resting)
        room.dice.get_mut("d1").unwrap().rest_start_tick = Some(0);
        room.tick_count = 10;

        let settled = room.check_settled_dice();
        assert!(settled.is_empty(), "Moving die should not settle");
        assert!(
            room.dice.get("d1").unwrap().rest_start_tick.is_none(),
            "rest_start_tick should be cleared when die is moving"
        );
    }

    /// A die that has been at rest long enough should be reported as settled with a face value.
    /// This test drives the die to rest by running the full physics simulation until the die
    /// lands on the floor and its velocity drops to near zero.
    #[test]
    fn test_check_settled_dice_settles_die_after_rest_duration() {
        let mut room = make_room_with_player_and_die("d1");
        room.roll_player_dice("p1", None);

        // Run physics until the die is genuinely at rest on the ground
        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();
        let mut at_rest = false;
        for _ in 0..600 {
            room.physics.step();
            if room.physics.is_at_rest(handle) {
                at_rest = true;
                break;
            }
        }
        assert!(at_rest, "Die should physically come to rest within 10 seconds");

        // First call to check_settled_dice: should record rest_start_tick
        room.tick_count = 100;
        let first_settled = room.check_settled_dice();
        assert!(first_settled.is_empty(), "First check should only record rest_start_tick, not settle yet");
        let start = room.dice.get("d1").unwrap().rest_start_tick;
        assert!(start.is_some(), "rest_start_tick should be recorded when die first comes to rest");

        // Advance tick_count past the rest threshold (~30 ticks for 500ms at 60Hz)
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss, clippy::cast_precision_loss)]
        let rest_ticks = (REST_DURATION_MS as f64 / (1000.0 / 60.0)) as u64 + 1;
        room.tick_count = 100 + rest_ticks;

        let settled = room.check_settled_dice();
        assert!(!settled.is_empty(), "Die should be reported settled after rest threshold");
        let (dice_id, face_value) = &settled[0];
        assert_eq!(dice_id, "d1");
        assert!((1..=6).contains(face_value), "D6 face value must be 1-6, got {face_value}");
        assert!(!room.dice.get("d1").unwrap().is_rolling, "Die should no longer be rolling");
        assert!(room.dice.get("d1").unwrap().face_value.is_some(), "Die should have a face value");
    }

    /// Regression: once a die settles, its body is put to sleep and MUST NOT
    /// drift when the simulation keeps stepping. Before the fix, resting dice
    /// were re-solved every substep and micro-drifted (visible jitter). Also
    /// asserts the body stays wakeable (a shove re-rolls it).
    ///
    /// Determinism (issue #205): this test used to roll the die with
    /// `roll_player_dice`, whose impulse/spin come from `thread_rng` — so the die
    /// came to rest at an unpredictable spot. ~10 % of runs it rested within one
    /// step of travel of the +X wall, the shove below drove it *into* that wall,
    /// and the die rebounded at only `die↔arena restitution` × shove
    /// (= 0.30 × 40 = 12 U/s) — under the 15.9 U/s knock threshold, so the wake
    /// assertion failed on an unrelated PR's CI. The die is now placed
    /// explicitly at the arena centre so nothing can absorb the shove.
    #[test]
    fn test_settled_die_is_frozen_and_does_not_jitter() {
        // Drop the die at the arena centre, axis-aligned, at zero velocity: no
        // RNG anywhere in the setup, so the rest pose is reproducible.
        let mut room = make_room_with_die_at("d1", [0.0, crate::physics::SPAWN_HEIGHT, 0.0], [0.0, 0.0, 0.0, 1.0]);
        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();

        // Settle through the REAL pipeline (rest debounce and all) rather than a
        // fixed tick count: a condition loop can't confirm a rest the simulation
        // hasn't actually reached, and `check_settled_dice`'s REST_DURATION_MS
        // window rejects the momentary zero-velocity apex of a bounce.
        let mut settled_face = None;
        for _ in 0..1200 {
            let (_, newly_settled, _) = room.physics_tick();
            if let Some((_, face)) = newly_settled.iter().find(|(id, _)| id == "d1") {
                settled_face = Some(*face);
                break;
            }
        }
        assert!(settled_face.is_some(), "die should settle within 1200 ticks");
        assert!(!room.dice.get("d1").unwrap().is_rolling, "settled die is no longer rolling");

        // It settled *on the floor*, not frozen mid-flight — otherwise the
        // no-drift assertion below would be trivially true.
        let resting = room.physics.get_position(handle).expect("position");
        assert!(
            (resting[1] - crate::dice::D6_HALF_EXTENT).abs() < 0.05,
            "die must rest flat on the floor, got y={}",
            resting[1]
        );

        // Capture pose, then keep stepping. A slept body is excluded from
        // integration, so the pose must be bit-stable (no jitter).
        let before = resting;
        for _ in 0..180 {
            room.physics.step();
        }
        let after = room.physics.get_position(handle).expect("position");
        let drift = ((after[0] - before[0]).powi(2)
            + (after[1] - before[1]).powi(2)
            + (after[2] - before[2]).powi(2))
        .sqrt();
        // Exact zero, not a tolerance: with the die placed deterministically the
        // slept body is excluded from integration outright, so the pose is
        // bit-stable. A tolerance here would be far too slack — a sleep-disabled
        // regression drifts only 1.07e-4 U from this pose, barely over the old
        // 1e-4 bound, so the guard would be a coin flip rather than a test.
        assert!(drift == 0.0, "settled die drifted {drift} U after sleeping (jitter regression)");
        assert!(
            room.physics.get_linear_speed(handle) < 1e-4,
            "slept die must report zero linear speed"
        );

        // Still wakeable: a hard shove must re-roll it (knock detection intact).
        //
        // Margin, derived from the constants in `physics.rs` rather than guessed:
        //   * shove          = 2.5 × KNOCK_WAKE_LINEAR_SPEED = 39.75 U/s
        //   * one `step()`   = TIME_SCALE/60 = 0.8/60 s = 13.3 ms
        //   * floor friction pair µ = (DICE_FRICTION + ARENA_FRICTION)/2 = 0.30, so the
        //     most one step can shed is µ·|GRAVITY|·Δt = 0.30 × 240 × 0.0133 = 0.96 U/s
        //   ⇒ post-step speed ≥ 38.79 U/s = 2.44 × the 15.9 U/s knock threshold.
        // The only thing that could eat more is a wall, and the nearest one is
        // WALL_HALF_X − D6_HALF_EXTENT = 3.95 U away — 7.4 steps of travel at this
        // speed — so the die cannot reach it inside the single step below.
        let shove = crate::physics::KNOCK_WAKE_LINEAR_SPEED * 2.5;
        room.physics.set_linear_velocity(handle, [shove, 0.0, 0.0]);
        room.physics.step();

        // The slept body genuinely re-entered integration (it moved), rather than
        // just carrying a velocity field nothing reads.
        let shoved = room.physics.get_position(handle).expect("position");
        assert!(
            shoved[0] - after[0] > 0.4,
            "shoved die must actually translate (slept body must wake), moved {} U",
            shoved[0] - after[0]
        );
        let post_speed = room.physics.get_linear_speed(handle);
        assert!(
            post_speed > crate::physics::KNOCK_WAKE_LINEAR_SPEED * 2.0,
            "shove must clear the knock threshold with margin, got {post_speed} U/s"
        );
        assert!(
            !room.wake_knocked_dice().is_empty(),
            "a shoved settled die must wake and re-roll"
        );
    }

    // ── wake_knocked_dice ────────────────────────────────────────────────────

    /// Force a die into a "settled" state (not rolling, has a face value, not dragged).
    fn mark_settled(room: &mut Room, die_id: &str, face: u32) {
        let die = room.dice.get_mut(die_id).unwrap();
        die.is_rolling = false;
        die.face_value = Some(face);
        die.rest_start_tick = None;
        die.drag_state = None;
    }

    /// A settled die shoved above the knock threshold must be re-woken: rolling again,
    /// face cleared, and reported with a positive impact speed.
    #[test]
    fn test_wake_knocked_dice_rewakes_settled_die() {
        let mut room = make_room_with_player_and_die("d1");
        mark_settled(&mut room, "d1", 4);

        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();
        room.physics.set_linear_velocity(handle, [20.0, 0.0, 0.0]);

        let knocked = room.wake_knocked_dice();

        assert_eq!(knocked.len(), 1, "Knocked settled die should be reported");
        assert_eq!(knocked[0].0, "d1");
        assert!(knocked[0].1 > crate::physics::KNOCK_WAKE_LINEAR_SPEED, "Impact speed should reflect the hit");
        let die = room.dice.get("d1").unwrap();
        assert!(die.is_rolling, "Knocked die should be rolling again");
        assert!(die.face_value.is_none(), "Knocked die's stale face must be cleared");
        assert!(room.is_simulating, "Simulation must stay alive to re-settle the knocked die");
    }

    /// A settled die that is barely moving (below the knock threshold) must stay settled
    /// so ordinary settling micro-jitter never wipes a valid face.
    #[test]
    fn test_wake_knocked_dice_ignores_slow_settled_die() {
        let mut room = make_room_with_player_and_die("d1");
        mark_settled(&mut room, "d1", 2);

        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();
        room.physics.set_linear_velocity(handle, [crate::physics::KNOCK_WAKE_LINEAR_SPEED * 0.5, 0.0, 0.0]);

        let knocked = room.wake_knocked_dice();

        assert!(knocked.is_empty(), "Sub-threshold motion should not knock a settled die");
        let die = room.dice.get("d1").unwrap();
        assert!(!die.is_rolling, "Slow settled die should stay settled");
        assert_eq!(die.face_value, Some(2), "Valid face must be preserved");
    }

    /// A die currently being dragged must never be treated as knocked — the drag system
    /// owns its motion.
    #[test]
    fn test_wake_knocked_dice_ignores_dragged_die() {
        let mut room = make_room_with_player_and_die("d1");
        mark_settled(&mut room, "d1", 5);
        let pos = room.dice.get("d1").unwrap().position;
        room.start_drag("p1", "d1", [0.0; 3], [pos[0] + 4.0, 2.0, pos[2]]).unwrap();

        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();
        room.physics.set_linear_velocity(handle, [20.0, 0.0, 0.0]);

        let knocked = room.wake_knocked_dice();
        assert!(knocked.is_empty(), "Dragged die should not be reported as knocked");
    }

    /// A fast-moving die that never had a settled face (still rolling from a throw) is not
    /// a "knock" — only previously-settled dice re-enter the pipeline this way.
    #[test]
    fn test_wake_knocked_dice_ignores_rolling_die() {
        let mut room = make_room_with_player_and_die("d1");
        room.dice.get_mut("d1").unwrap().is_rolling = true;
        room.dice.get_mut("d1").unwrap().face_value = None;

        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();
        room.physics.set_linear_velocity(handle, [20.0, 0.0, 0.0]);

        let knocked = room.wake_knocked_dice();
        assert!(knocked.is_empty(), "An already-rolling die is not a fresh knock");
    }

    /// End-to-end: a settled die that is knocked must re-settle and rebroadcast a fresh
    /// authoritative face via the normal `check_settled_dice` pipeline (no stale value).
    #[test]
    fn test_knocked_die_resettles_and_rebroadcasts_face() {
        let mut room = make_room_with_player_and_die("d1");

        // 1. Roll and let the die settle naturally to get an authoritative face.
        room.roll_player_dice("p1", None);
        let mut first_face = None;
        for _ in 0..1200 {
            let (_, newly_settled, _) = room.physics_tick();
            if let Some((_, face)) = newly_settled.iter().find(|(id, _)| id == "d1") {
                first_face = Some(*face);
                break;
            }
        }
        assert!(first_face.is_some(), "Die should settle with an initial face");
        assert!(!room.dice.get("d1").unwrap().is_rolling, "Die is settled before the knock");

        // 2. Knock it: apply a strong sideways+spin impulse, as another player's throw would.
        //    100 U/s (1.6 m/s) stays above the 15.9 U/s knock threshold even in the worst
        //    case where the die settled flush against a wall and this single physics_tick
        //    bounces it back (die↔wall restitution 0.30 ⇒ ~30 U/s post-bounce > 15.9).
        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();
        room.physics.set_linear_velocity(handle, [100.0, 2.0, 0.0]);
        room.physics.set_angular_velocity(handle, [4.0, 4.0, 4.0]);

        // 3. One tick re-wakes it and reports the knock.
        let (_, _, knocked) = room.physics_tick();
        assert!(knocked.iter().any(|(id, _)| id == "d1"), "Knock should be reported for feedback");
        assert!(room.dice.get("d1").unwrap().is_rolling, "Knocked die is rolling again");
        assert!(room.dice.get("d1").unwrap().face_value.is_none(), "Stale face cleared after knock");

        // 4. It must re-settle and rebroadcast a fresh face value.
        let mut resettled_face = None;
        for _ in 0..1200 {
            let (_, newly_settled, _) = room.physics_tick();
            if let Some((_, face)) = newly_settled.iter().find(|(id, _)| id == "d1") {
                resettled_face = Some(*face);
                break;
            }
        }
        assert!(resettled_face.is_some(), "Knocked die must re-settle and rebroadcast a face");
        let face = resettled_face.unwrap();
        assert!((1..=6).contains(&face), "Rebroadcast D6 face must be 1-6, got {face}");
        assert_eq!(room.dice.get("d1").unwrap().face_value, Some(face), "Authoritative face is updated");
    }

    /// A drag target beyond a wall is clamped to the arena interior so a dragged
    /// die (velocity-driven, overriding the contact solver) can't be pushed through
    /// the wall. Y is left untouched.
    #[test]
    fn update_drag_clamps_target_inside_the_arena() {
        let mut room = make_room_with_player_and_die("d1");
        room.start_drag("p1", "d1", [0.0; 3], [0.0, 3.5, 0.0]).unwrap();
        // Aim far outside every wall (+X, +Z) and above.
        room.update_drag("p1", "d1", [100.0, 3.5, 100.0]).unwrap();
        let t = room.dice.get("d1").unwrap().drag_state.as_ref().unwrap().target_position;
        let max_x = room.bounds.half_x - DRAG_WALL_MARGIN;
        let max_z = room.bounds.half_z - DRAG_WALL_MARGIN;
        assert!((t[0] - max_x).abs() < 1e-4, "x clamped to interior: {}", t[0]);
        assert!((t[2] - max_z).abs() < 1e-4, "z clamped to interior: {}", t[2]);
        assert!((t[1] - 3.5).abs() < 1e-4, "y (hover plane) untouched: {}", t[1]);
        // A target already inside is passed through unchanged.
        room.update_drag("p1", "d1", [1.0, 3.5, -2.0]).unwrap();
        let t2 = room.dice.get("d1").unwrap().drag_state.as_ref().unwrap().target_position;
        assert_eq!(t2, [1.0, 3.5, -2.0]);
    }

    // ── drag rotation: proportional to cursor speed, decelerates when still ───

    /// Peak drag-spin over a bounded back-and-forth sweep at the given cursor step.
    fn peak_drag_omega(step: f32) -> f32 {
        let mut room = make_room_with_player_and_die("d1");
        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();
        room.start_drag("p1", "d1", [0.0; 3], [0.0, 3.5, 0.0]).unwrap();
        let (mut z, mut dir, mut peak) = (0.0_f32, 1.0_f32, 0.0_f32);
        for _ in 0..200 {
            z += dir * step;
            if z > 3.0 {
                z = 3.0;
                dir = -1.0;
            } else if z < -3.0 {
                z = -3.0;
                dir = 1.0;
            }
            room.update_drag("p1", "d1", [0.0, 3.5, z]).unwrap();
            room.apply_drag_forces();
            room.physics.step();
            peak = peak.max(room.physics.get_angular_speed(handle));
        }
        peak
    }

    /// Drag spin must scale with how fast the cursor moves: a faster sweep spins the
    /// die more. (Inertia-independent SET-toward-target replaces the old
    /// torque-accumulating drag; there is no windup to bound.)
    #[test]
    fn drag_spin_scales_with_cursor_speed() {
        let slow = peak_drag_omega(0.05);
        let fast = peak_drag_omega(0.20);
        assert!(slow > 0.0, "a moving cursor must roll the die, got {slow}");
        assert!(
            fast > slow * 1.5,
            "faster cursor must spin the die more: slow={slow} fast={fast}"
        );
    }

    /// Drag spin must decelerate toward zero when the cursor stops moving (the
    /// target ω falls with the chase speed, and ω approaches it each tick).
    #[test]
    fn drag_spin_decelerates_when_cursor_holds_still() {
        let mut room = make_room_with_player_and_die("d1");
        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();
        room.start_drag("p1", "d1", [0.0; 3], [0.0, 3.5, 0.0]).unwrap();
        // Build up spin with a brisk sweep.
        let (mut z, mut dir) = (0.0_f32, 1.0_f32);
        for _ in 0..80 {
            z += dir * 0.2;
            if z > 3.0 { z = 3.0; dir = -1.0; } else if z < -3.0 { z = -3.0; dir = 1.0; }
            room.update_drag("p1", "d1", [0.0, 3.5, z]).unwrap();
            room.apply_drag_forces();
            room.physics.step();
        }
        let moving = room.physics.get_angular_speed(handle);
        assert!(moving > 0.5, "sweep should have built spin, got {moving}");
        // Hold the cursor still — spin must bleed off.
        for _ in 0..90 {
            room.update_drag("p1", "d1", [0.0, 3.5, z]).unwrap();
            room.apply_drag_forces();
            room.physics.step();
        }
        let still = room.physics.get_angular_speed(handle);
        assert!(
            still < moving * 0.3,
            "spin must decelerate when the cursor stops: moving={moving} still={still}"
        );
    }

    // ── quasi-static tip re-detection (FIX 5) ────────────────────────────────

    /// A settled die slowly tipped onto a new face — below both velocity knock
    /// thresholds the whole time — must be re-detected via the orientation-drift
    /// check and rebroadcast a fresh authoritative face.
    #[test]
    fn test_quasi_static_tip_resettles_and_updates_face() {
        // Hamilton product of quaternions in `[x, y, z, w]` form.
        fn qmul(a: [f32; 4], b: [f32; 4]) -> [f32; 4] {
            let (ax, ay, az, aw) = (a[0], a[1], a[2], a[3]);
            let (bx, by, bz, bw) = (b[0], b[1], b[2], b[3]);
            [
                aw * bx + ax * bw + ay * bz - az * by,
                aw * by - ax * bz + ay * bw + az * bx,
                aw * bz + ax * by - ay * bx + az * bw,
                aw * bw - ax * bx - ay * by - az * bz,
            ]
        }

        let mut room = make_room_with_player_and_die("d1");

        // 1. Roll and settle naturally so the real pipeline records settled_rotation.
        room.roll_player_dice("p1", None);
        let mut first_face = None;
        for _ in 0..1200 {
            let (_, s, _) = room.physics_tick();
            if let Some((_, f)) = s.iter().find(|(id, _)| id == "d1") {
                first_face = Some(*f);
                break;
            }
        }
        assert!(first_face.is_some(), "die settles with an initial face");
        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();
        let settled = room.physics.get_rotation(handle).unwrap();

        // 2. Quasi-statically tip the body 90° about X (a valid new resting face) at
        //    rest — below both velocity knock thresholds — as a dragged neighbour
        //    slowly bulldozing it would. The relative rotation is exactly 90°.
        let tipped = qmul([0.707_106_77, 0.0, 0.0, 0.707_106_77], settled);
        room.physics.set_rotation(handle, tipped);
        room.physics.set_linear_velocity(handle, [0.0, 0.0, 0.0]);
        room.physics.set_angular_velocity(handle, [0.0, 0.0, 0.0]);
        assert!(
            !room.physics.is_knocked(handle),
            "the tip stays below the velocity knock thresholds (speed-based knock cannot fire)"
        );

        // 3. One tick syncs the tipped orientation and the drift check re-wakes it.
        let (_, _, knocked) = room.physics_tick();
        assert!(knocked.iter().any(|(id, _)| id == "d1"), "quasi-static tip must register as a knock");
        assert!(room.dice.get("d1").unwrap().is_rolling, "tipped die is rolling again");
        assert!(room.dice.get("d1").unwrap().face_value.is_none(), "stale face cleared after tip");

        // 4. It re-settles and rebroadcasts a fresh authoritative face.
        let mut resettled = None;
        for _ in 0..1200 {
            let (_, s, _) = room.physics_tick();
            if let Some((_, f)) = s.iter().find(|(id, _)| id == "d1") {
                resettled = Some(*f);
                break;
            }
        }
        assert!(resettled.is_some(), "tipped die must re-settle with a fresh face");
        assert_eq!(
            room.dice.get("d1").unwrap().face_value,
            resettled,
            "authoritative face_value is updated after the tip"
        );
    }

    /// The mirror of the tip check: a settled die that only micro-drifts in
    /// orientation (below SETTLED_ORIENTATION_KNOCK_ANGLE) must stay settled, so
    /// solver jitter never wipes a valid face.
    #[test]
    fn test_sub_threshold_orientation_drift_keeps_settled() {
        let mut room = make_room_with_player_and_die("d1");
        mark_settled(&mut room, "d1", 4);
        {
            let die = room.dice.get_mut("d1").unwrap();
            die.settled_rotation = Some([0.0, 0.0, 0.0, 1.0]);
            // ~10° about X (< 22.5° threshold).
            die.rotation = [0.087_155_74, 0.0, 0.0, 0.996_194_7];
        }
        let handle = room.dice.get("d1").unwrap().body_handle.unwrap();
        room.physics.set_linear_velocity(handle, [0.0, 0.0, 0.0]);
        room.physics.set_angular_velocity(handle, [0.0, 0.0, 0.0]);

        let knocked = room.wake_knocked_dice();
        assert!(knocked.is_empty(), "sub-threshold orientation drift must not re-wake a settled die");
        assert_eq!(room.dice.get("d1").unwrap().face_value, Some(4), "valid face preserved");
    }
}
