import { useEffect, useMemo, useState } from 'react';
import type { Box, MeshElement } from '../types';
import type { Cloud } from './cloud';
import { measureDeviation, type Deviation } from './deviation';

type Request = { source: Cloud; element: MeshElement; box: Box; tolerance: number };
export type MeasureState = { request: Request; progress?: number; result?: Deviation; error?: string };

export function useDeviation(source: Cloud | undefined, element: MeshElement | undefined,
  extent: string, tolerance?: number) {
  const limit = tolerance && Number.isFinite(tolerance) && tolerance > 0 ? tolerance : 0.03;
  const request = useMemo<Request | undefined>(() => element && source ? {
    source, element, box: extent.split(',').map(Number) as Box, tolerance: limit,
  } : undefined, [source, element, extent, limit]);
  const [state, setState] = useState<MeasureState>();
  useEffect(() => {
    setState(undefined);
    if (!request) return;
    const controller = new AbortController();
    const { signal } = controller;
    const { source, element, box, tolerance } = request;
    measureDeviation(source, element, box, tolerance, signal, progress => {
      if (!signal.aborted) setState({ request, progress });
    }).then(result => {
      if (!signal.aborted) setState({ request, result });
    }).catch(e => {
      if (!signal.aborted) setState({ request, error: e instanceof Error ? e.message : '无法计算表面偏差' });
    });
    return () => controller.abort();
  }, [request]);
  return state?.request === request ? state : undefined;
}
