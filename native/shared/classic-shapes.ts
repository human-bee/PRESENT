import type { TLBaseShape } from '@tldraw/tlschema';
import type { JsonObject } from '@tldraw/utils';
import { T } from '@tldraw/validate';

type Box = { w: number; h: number };
type ClassicProps = {
  custom: Box & {
    name: string; customComponent: string; state?: JsonObject | null;
    pinned?: boolean; pinnedX?: number | null; pinnedY?: number | null; userResized?: boolean;
  };
  toolbox: Box & { name: string };
  infographic: Box;
  mermaid_stream: Box & {
    name: string; mermaidText: string; compileState?: string; renderState?: string;
    streamId?: string; keepLastGood?: boolean;
  };
};

declare module '@tldraw/tlschema' {
  interface TLGlobalShapePropsMap extends ClassicProps {}
}
export type ClassicShape<T extends keyof ClassicProps> = TLBaseShape<T, ClassicProps[T]>;

const box = { w: T.nonZeroFiniteNumber, h: T.nonZeroFiniteNumber };
const text = T.string.check(value => {
  if (value.length > 16000) throw new Error('Classic text exceeds the record limit.');
});
export const classicShapes = {
  custom: { props: {
    ...box, name: text, customComponent: text, state: T.optional(T.nullable(T.jsonDict())),
    pinned: T.optional(T.boolean), userResized: T.optional(T.boolean),
    pinnedX: T.optional(T.nullable(T.number)), pinnedY: T.optional(T.nullable(T.number)),
  } },
  toolbox: { props: { ...box, name: text } },
  infographic: { props: box },
  mermaid_stream: { props: {
    ...box, name: text, mermaidText: text, compileState: T.optional(text),
    renderState: T.optional(text), streamId: T.optional(text), keepLastGood: T.optional(T.boolean),
  } },
};
