import { memo, type RefObject } from 'react';
import type { LabPreview } from '../labView';

type Props = {
  group: RefObject<SVGGElement>;
  preview: LabPreview;
  selected?: number;
  hover?: number;
};

// The stage only needs to update the group's affine transform while navigating.
// All hits still pass through its pointer handlers, including taps versus drags.
export const LabEdges = memo(function LabEdges({ group, preview, selected, hover }: Props) {
  const { outline, original } = preview;
  const [ox, oy] = outline[0];
  const path = (ring: number[][]) => ring.map(([x,y]) => [x-ox, y-oy].join(',')).join(' ');
  const segment = (i: number) => {
    const [x, y] = outline[i], [u, v] = outline[(i+1) % outline.length];
    return { x1: x-ox, y1: y-oy, x2: u-ox, y2: v-oy };
  };
  return <svg className="sv-layer sv-lab-edges" aria-hidden="true" data-testid="lab-overlay" data-edge={selected}>
    <g ref={group}>
      {original?.length ? <polygon points={path(original)} className="sv-edge-original"/> : null}
      <polygon points={path(outline)} className="sv-edge-halo"/>
      {outline.map((_, i) => <line key={i} data-testid={'lab-edge-'+i} {...segment(i)}/>)}
      {selected !== undefined && outline[selected] && <>
        <line className="sv-edge-outline" {...segment(selected)}/>
        <line className="sv-edge-active" {...segment(selected)}/>
      </>}
      {hover !== undefined && hover !== selected && outline[hover] &&
        <line className="sv-edge-hover" {...segment(hover)}/>}
    </g>
  </svg>;
});
