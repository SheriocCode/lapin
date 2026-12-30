import { describe, expect, it } from 'vitest';
import { boxCentre, boxPlanes, rotateBox, toBox, type SectionBox } from './sectionBox';
import { localBounds, resizeSlice, shiftSlice, slide, storeyRange, widthOf, withRange } from './sectionSlice';

const room: SectionBox = { min: [0,0,-1.25], max: [12,7.8,2.65] };
describe('local section controls', () => {
  it('uses the next higher level, skipping duplicate elevations', () => {
    expect(storeyRange(-1.25,[6.55,-1.25,2.65,-1.25],30)).toEqual([-1.25,2.65]);
    expect(storeyRange(2.65,[2.65,-1.25],6)).toEqual([2.65,6]);
    expect(storeyRange(2.65,[2.65],1)).toBeNull();
  });
  it('isolates 900–1100 mm above a negative datum without moving X or Y', () => {
    const cut = withRange(room,2,-1.25+0.9,-1.25+1.1);
    expect(widthOf(cut,2)).toBeCloseTo(.2);
    const inside = (z:number) => boxPlanes(cut).every(({normal:[a,b,c],constant})=>a+b+c*z+constant>=0);
    expect([-.36,-.25,-.14].map(inside)).toEqual([false,true,false]);
    expect(room.min[2]).toBe(-1.25);
  });
  it('keeps both boundaries in order, even when dragging across a very thin slice', () => {
    expect(widthOf(slide(room,2,'min',9,[-2,4]),2)).toBeCloseTo(.05);
    expect(widthOf(slide(room,2,'max',-9,[-2,4]),2)).toBeCloseTo(.05);
    expect(slide(room,0,'min',-9,[-3,15]).min[0]).toBe(-3);
  });
  it('moves both ends and stops at the ruler limit without changing thickness', () => {
    const thin = resizeSlice(room,1,.1);
    const next = shiftSlice(thin,1,.1,[0,7.8]);
    expect(next.min[1]).toBeCloseTo(thin.max[1]);
    const end = slide(next,1,'move',15,[0,7.8]);
    expect(end.max[1]).toBeCloseTo(7.8);
    expect(widthOf(end,1)).toBeCloseTo(.1);
    expect(slide(end,1,'move',-14,[0,7.8]).min[1]).toBeCloseTo(0);
  });
  it('moves along the rotated local axis, preserving the other bounds', () => {
    const b = rotateBox(room, Math.PI/2);
    const p = boxCentre(shiftSlice(b,0,1));
    expect(p.x).toBeCloseTo(6);
    expect(p.y).toBeCloseTo(4.9);
    expect(p.z).toBeCloseTo(.7);
    expect(boxCentre(resizeSlice(b,0,.1)).y).toBeCloseTo(3.9);
  });
  it('includes every visible corner of a rotated survey, even a flat station', () => {
    const b = localBounds([-2,0,7],[8,5,7],-.75);
    for (const x of [-2,8]) for (const y of [0,5]) {
      toBox(b,{x,y,z:7}).forEach((val,k)=>{
        expect(val).toBeGreaterThan(b.min[k]);
        expect(val).toBeLessThan(b.max[k]);
      });
    }
    expect(widthOf(b,2)).toBe(1);
  });
});
