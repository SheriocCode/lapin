import { create } from 'zustand';
import type { MeshElement } from './types';

/** Transient viewport state. XY contours and top are in the same world frame as the model. */
export type LabPreview = {
  run: string;
  key: string;
  top: number;
  outline: number[][];
  original?: number[][];
  candidateMesh?: MeshElement[];
  picking: boolean;
};

interface LabView {
  preview?: LabPreview;
  /** Zero based, including the closing segment from the last vertex to the first. */
  edge?: number;
  show: (preview?: LabPreview) => void;
  pick: (edge?: number) => void;
}

export const useLabView = create<LabView>((set, get) => ({
  show: preview => set({ preview, edge: undefined }),
  pick: edge => {
    const preview = get().preview;
    if (edge === undefined || (preview && Number.isInteger(edge) && edge >= 0 && edge < preview.outline.length))
      set({ edge });
  },
}));

// A run's baseline, live preview and other alternatives can share the same element
// names. Only the retained model may host an independent experiment overlay.
export function matchingPreview(preview?: LabPreview, meshUrl?: string, selected?: string) {
  if (preview && selected === preview.key && meshUrl === '/api/runs/' + preview.run + '/mesh.json') return preview;
}
