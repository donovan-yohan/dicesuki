import { useNavigate } from 'react-router-dom'
import { PublicRoomList } from './PublicRoomList'
import { RoomPage } from './RoomEntry'

export function RoomBrowser() {
  const navigate = useNavigate()
  return (
    <RoomPage title="Public rooms">
      <PublicRoomList onSelect={roomId => navigate(`/room/${roomId}`)} />
    </RoomPage>
  )
}
