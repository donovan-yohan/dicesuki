import { useDeviceMotionState } from '../../contexts/DeviceMotionContext'
import { getMotionControl } from '../../lib/multiplayerMessages'
import { useMultiplayerStore } from '../../store/useMultiplayerStore'
import { useUIStore } from '../../store/useUIStore'

/**
 * Explains why tilt/shake is (or isn't) doing anything, so motion is never
 * silently dead. Solo needs it as much as a room: a blocked sensor looks the
 * same in both. Shown only once the local player has opted into motion (Shake
 * in the Bottom Nav, which also runs the iOS permission flow).
 *
 * Surfaces, in priority order:
 * - the room policy being `off` (host disabled motion for everyone),
 * - device-motion permission being blocked (`denied` — needs OS Settings),
 * - orientation permission being unavailable while shake remains enabled,
 * - permission not yet granted (`prompt` — turn Shake off and on to ask again).
 *
 * When both permissions are granted and the policy allows motion, no hint is shown —
 * tilting and shaking just work.
 */
export function RoomMotionHint() {
  const { isSupported, permissionState, orientationPermissionState } = useDeviceMotionState()
  const motionMode = useUIStore((s) => s.motionMode)
  const roomSettings = useMultiplayerStore((s) => s.roomSettings)
  const motionControl = getMotionControl(roomSettings)

  // Nothing to say on devices without a motion sensor, or before the player
  // opts into motion via the Bottom Nav toggle.
  if (!isSupported || permissionState === 'unsupported') return null
  if (!motionMode) return null

  let message: string | null = null
  let tone: 'muted' | 'warning' = 'muted'

  if (motionControl === 'off') {
    message = 'Tilt and shake controls are off for this room'
  } else if (permissionState === 'denied') {
    message = 'Motion blocked — enable it in your device Settings'
    tone = 'warning'
  } else if (permissionState === 'prompt') {
    message = 'Turn Shake off and on to allow motion'
  } else if (orientationPermissionState === 'denied') {
    message = 'Tilt blocked — enable orientation access in your device Settings; shake still works'
    tone = 'warning'
  } else if (orientationPermissionState === 'unsupported') {
    message = 'Tilt unavailable on this device — shake still works'
  }

  if (!message) return null

  return (
    <div data-testid="room-motion-hint" role="status"
      className={`ds-notice text-center ${tone === 'warning' ? 'text-theme-error' : ''}`}>
      {message}
    </div>
  )
}
