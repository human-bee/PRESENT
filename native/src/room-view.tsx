import type { PeopleLayout } from './people';

export function RoomViewSettings({ name, setName, layout, setLayout }: {
  name: string;
  setName: (next: string) => void;
  layout: PeopleLayout;
  setLayout: (next: PeopleLayout) => void;
}) {
  return <div className="room-preferences">
    <label>Your name
      <input value={name} onChange={event => setName(event.target.value.slice(0, 40))}
        placeholder="Your name" maxLength={40}/>
    </label>
    <label>Video layout
      <select value={layout} onChange={event => setLayout(event.target.value as PeopleLayout)}>
        <option value="floating">Floating</option>
        <option value="right">Right rail</option>
        <option value="corners">Four corners</option>
        <option value="gallery">Gallery</option>
      </select>
    </label>
  </div>;
}
