use nalgebra::{UnitQuaternion, Vector3};
use crate::dice::get_face_normals;
use crate::messages::DiceType;

/// Detect which face is pointing up given a quaternion rotation.
///
/// This is the sole authoritative face detection. Client-side face detection was
/// removed per Shared-ADR-005 / Frontend-ADR-001: the room (native server or
/// in-browser wasm room) detects the face and emits it on `die_settled`, and the
/// client consumes that value rather than recomputing it. There is deliberately
/// no client counterpart to keep in sync.
///
/// Algorithm:
/// 1. For each face normal, rotate it by the die's quaternion
/// 2. Dot the rotated normal with the target direction (up or down)
/// 3. The face with the highest dot product is the one showing
///
/// For d4: we check which face points DOWN (d4 rests on a face, value is on top vertex)
/// For all others: we check which face points UP
#[must_use]
pub fn detect_face_value(rotation: [f32; 4], dice_type: DiceType) -> u32 {
    let quat = UnitQuaternion::from_quaternion(
        nalgebra::Quaternion::new(rotation[3], rotation[0], rotation[1], rotation[2])
    );

    let faces = get_face_normals(dice_type);

    // D4 reads from the bottom face (value on top), others read from top
    let target = match dice_type {
        DiceType::D4 => Vector3::new(0.0, -1.0, 0.0),
        _ => Vector3::new(0.0, 1.0, 0.0),
    };

    let mut best_value = 1;
    let mut best_dot = f32::NEG_INFINITY;

    for face in &faces {
        let rotated_normal = quat * face.normal;
        let dot = rotated_normal.dot(&target);
        if dot > best_dot {
            best_dot = dot;
            best_value = face.value;
        }
    }

    best_value
}

/// Turn a die so it shows `face` where it now shows another, without changing the
/// space it fills.
///
/// Dice are symmetrical, so for any two faces some turn maps the solid onto itself and
/// one face onto the other. Nothing touching the die can tell the difference. Returns
/// `rotation` unchanged for a face the die does not have.
#[must_use]
pub fn turn_to_face(rotation: [f32; 4], dice_type: DiceType, face: u32) -> [f32; 4] {
    let faces = get_face_normals(dice_type);
    let showing = detect_face_value(rotation, dice_type);
    let normal_of = |value| faces.iter().find(|item| item.value == value).map(|item| item.normal.normalize());
    let (Some(from), Some(to)) = (normal_of(face), normal_of(showing)) else { return rotation };

    // Half a turn about any square axis when the two faces are opposite.
    let align = UnitQuaternion::rotation_between(&from, &to).unwrap_or_else(|| {
        let across = if from.x.abs() < 0.9 { Vector3::x() } else { Vector3::y() };
        UnitQuaternion::from_axis_angle(&nalgebra::Unit::new_normalize(from.cross(&across)), std::f32::consts::PI)
    });
    // Then spin about that face until every other face lines up as well.
    let axis = nalgebra::Unit::new_normalize(to);
    let flat = |v: Vector3<f32>| v - to * v.dot(&to);
    let misfit = |turn: &UnitQuaternion<f32>| faces.iter()
        .map(|a| faces.iter().map(|b| (turn * a.normal.normalize() - b.normal.normalize()).norm()).fold(f32::INFINITY, f32::min))
        .fold(0.0, f32::max);
    let Some(side) = faces.iter().map(|item| flat(align * item.normal.normalize())).find(|v| v.norm() > 0.1) else { return rotation };
    let turn = faces.iter()
        .map(|item| flat(item.normal.normalize()))
        .filter(|v| v.norm() > 0.1)
        .map(|v| UnitQuaternion::from_axis_angle(&axis, side.cross(&v).dot(&to).atan2(side.dot(&v))) * align)
        .min_by(|a, b| misfit(a).total_cmp(&misfit(b)))
        .unwrap_or(align);

    let pose = UnitQuaternion::from_quaternion(nalgebra::Quaternion::new(rotation[3], rotation[0], rotation[1], rotation[2])) * turn;
    [pose.i, pose.j, pose.k, pose.w]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turning_to_any_face_leaves_the_solid_exactly_where_it_was() {
        use crate::dice::get_dice_vertices;
        let start = UnitQuaternion::from_euler_angles(0.4, 1.1, -0.7);
        let place = |q: [f32; 4], v: &nalgebra::Point3<f32>| {
            UnitQuaternion::from_quaternion(nalgebra::Quaternion::new(q[3], q[0], q[1], q[2])) * v
        };
        for kind in [DiceType::D4, DiceType::D6, DiceType::D8, DiceType::D10, DiceType::D10Tens, DiceType::D12, DiceType::D20] {
            // The d6 collider is a cuboid, so its corners are not in the vertex table.
            let corners = if kind == DiceType::D6 {
                (0..8u8).map(|i| nalgebra::point![f32::from(i & 1) - 0.5, f32::from(i >> 1 & 1) - 0.5, f32::from(i >> 2) - 0.5]).collect()
            } else {
                get_dice_vertices(kind)
            };
            let rotation = [start.i, start.j, start.k, start.w];
            for face in get_face_normals(kind) {
                let turned = turn_to_face(rotation, kind, face.value);
                assert_eq!(detect_face_value(turned, kind), face.value, "{kind:?}");
                for corner in &corners {
                    let at = place(turned, corner);
                    let gap = corners.iter().map(|other| (place(rotation, other) - at).norm()).fold(f32::INFINITY, f32::min);
                    assert!(gap < 0.01, "{kind:?} face {} moves a corner by {gap}", face.value);
                }
            }
        }
    }
    use std::f32::consts::PI;

    #[test]
    fn test_d6_identity_rotation_is_6() {
        // Identity quaternion [0, 0, 0, 1] = no rotation
        // D6 face 6 has normal (0, 1, 0) = pointing up = top face
        let value = detect_face_value([0.0, 0.0, 0.0, 1.0], DiceType::D6);
        assert_eq!(value, 6, "Identity rotation should show face 6 (top)");
    }

    #[test]
    fn test_d6_flipped_upside_down_is_1() {
        // Rotate 180 degrees around X axis: face 1 (bottom) now points up
        let quat = UnitQuaternion::from_axis_angle(
            &Vector3::x_axis(),
            PI,
        );
        let q = quat.quaternion();
        let value = detect_face_value([q.i, q.j, q.k, q.w], DiceType::D6);
        assert_eq!(value, 1, "Flipped d6 should show face 1");
    }

    #[test]
    fn test_d6_rotated_90_around_x() {
        // 90 degrees around X axis: face 5 (back, normal 0,0,-1) ends up pointing up
        let quat = UnitQuaternion::from_axis_angle(
            &Vector3::x_axis(),
            PI / 2.0,
        );
        let q = quat.quaternion();
        let value = detect_face_value([q.i, q.j, q.k, q.w], DiceType::D6);
        assert_eq!(value, 5, "90deg X rotation should show face 5");
    }

    #[test]
    fn test_d6_rotated_90_around_z() {
        // 90 degrees around Z axis: face 3 (right, normal 1,0,0) ends up pointing up
        let quat = UnitQuaternion::from_axis_angle(
            &Vector3::z_axis(),
            PI / 2.0,
        );
        let q = quat.quaternion();
        let value = detect_face_value([q.i, q.j, q.k, q.w], DiceType::D6);
        assert_eq!(value, 3, "90deg Z rotation should show face 3");
    }

    #[test]
    fn test_d20_identity_returns_valid_value() {
        let value = detect_face_value([0.0, 0.0, 0.0, 1.0], DiceType::D20);
        assert!((1..=20).contains(&value), "D20 value should be 1-20, got {value}");
    }

    #[test]
    fn test_all_dice_types_return_valid_range() {
        let types_and_max = [
            (DiceType::D4, 4),
            (DiceType::D6, 6),
            (DiceType::D8, 8),
            (DiceType::D10, 9), // D10 values are 0-9
            (DiceType::D10Tens, 90), // percentile tens die reads 00-90
            (DiceType::D12, 12),
            (DiceType::D20, 20),
        ];
        for (dice_type, max) in types_and_max {
            let value = detect_face_value([0.0, 0.0, 0.0, 1.0], dice_type);
            assert!(value <= max, "{dice_type:?} returned {value}, expected <= {max}");
        }
    }

    #[test]
    fn test_d10tens_reads_ten_times_the_d10_face() {
        // Same solid, same detection algorithm: for any rotation the tens die must
        // land on the same face index as the d10 and report 10× its digit. This is
        // what makes `tens + ones` a valid percentile result.
        let axes = [Vector3::x_axis(), Vector3::y_axis(), Vector3::z_axis()];
        for (index, axis) in axes.into_iter().enumerate() {
            for step in 0..12 {
                #[allow(clippy::cast_precision_loss)]
                let angle = (step as f32).mul_add(PI / 6.0, index as f32 * 0.37);
                let quat = UnitQuaternion::from_axis_angle(&axis, angle);
                let q = quat.quaternion();
                let rotation = [q.i, q.j, q.k, q.w];
                let ones = detect_face_value(rotation, DiceType::D10);
                let tens = detect_face_value(rotation, DiceType::D10Tens);
                assert_eq!(tens, ones * 10, "rotation {rotation:?}: {tens} != {ones}×10");
            }
        }
    }
}
