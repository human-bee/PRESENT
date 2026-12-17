import type { Part } from '../../shared/assembly';
export type FaceProps = {
  part: Part;
  nodes: Part[];
  full: boolean;
  select: (key: string) => void;
  act: (action: 'roll' | 'heal' | 'hurt' | 'toggle') => void;
};
