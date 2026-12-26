/**
 * Scan to BIM (docs/plan-scan-to-bim.md), stage S0's interface (S1–S2's Detect from scan and S3's assistant tools beside it): Check against scan measures the selected elements against the
 * linked point clouds (the engine's `scan` module), the Scan deviation dialog lists them, Show colours one element's scanned
 * points by their distance in 3D, and the properties panel shows an element's last figures.
 */

import { ScanSearch, Boxes } from 'lucide-react';
import type { LapinModule } from '../../platform/module';
import { lazyPart } from '../../platform/lazyPart';
import { checkSelection, hasCloud, selectedElements } from './scan';
import { ScanMap3D, ScanMapCard } from './ScanMap3D';
import { ScanSection, checked } from './ScanSection';
import { openDetect } from './detect';
import { Detect3D, DetectPlan } from './DetectGhost';
import { scanAssistant } from './assistantEnv';
import { agentsEnabled, pages, labels, type ScanPage } from './agentState';
import { ScanView, ProjectClouds } from './agentSlots';
import { CodexWallGhost3D } from './codexWall';
import { Revision3D } from './production/revisionView';
import { DirectCloud3D } from './production/DirectCloud';
import { agentRibbon } from './agentRibbon';
import { addPhrases } from '../../i18n';

// Dynamic native scan messages carry their measured values through the module phrase API.
if (agentsEnabled) addPhrases('zh', { patterns: [
  [String.raw`^([\d,.\s]+) points on other surfaces near it \(a floor, a ceiling, a crossing wall\) left out\.$`, '已排除邻近地面、顶面及交叉墙体上的 {1} 个点。'],
  [String.raw`^No scanned point lies within ([\d.]+) m of the element\.$`, '构件周围 {1} m 内没有扫描点。'],
] });

// Fetched the first time it is opened (platform/lazyPart.tsx).
const ScanDialog = lazyPart(() => import('./ScanDialog').then((m) => m.ScanDialog), { title: 'Scan deviation' });

const DetectPanel = lazyPart(() => import('./DetectPanel').then((m) => m.DetectPanel), { title: 'Scan candidates' });

const agentViews = Object.fromEntries((Object.keys(pages) as ScanPage[]).map(page=>[
  pages[page], {label:labels[page],component:()=> <ScanView page={page}/>},
]));

const scan: LapinModule = {
  id: 'scan',
  name: 'Scan to BIM',
  summary: 'Checks elements against the linked point clouds: their distances to the scan, the share within the tolerance, the coverage, and a colour map in 3D; finds walls, slabs, doors and windows in them as candidates to accept.',
  browserSections: agentsEnabled ? [ProjectClouds] : undefined,
  views: agentsEnabled ? agentViews : undefined,
  tabs: [...(agentsEnabled ? [agentRibbon] : []), {
    // Beside Links on the Manage tab, where the point clouds are linked, placed and cropped.
    id: 'manage', label: 'Manage', order: 80,
    groups: [{
      label: 'Scan', after: 'Files',
      tools: [{
        id: 'scan.detect', label: 'Detect from scan…', icon: Boxes,
        tooltip: 'Find the walls, slabs, doors and windows in the linked point clouds and list them as candidates to accept: ghosts over the plan and in 3D',
        enabled: () => hasCloud(),
        run: () => openDetect(),
      }, {
        id: 'scan.check', label: 'Check against scan', icon: ScanSearch,
        tooltip: 'How far the selected elements lie from the point clouds shown: distances, coverage and a colour map',
        enabled: () => selectedElements().length > 0 && hasCloud(),
        run: () => void checkSelection(),
      }],
    }],
  }],
  dialogs: { scanDeviation: ScanDialog, scanDetect: DetectPanel },
  overlays: [ScanMapCard],
  overlays3d: [ScanMap3D, Detect3D, ...(agentsEnabled ? [CodexWallGhost3D, DirectCloud3D, Revision3D] : [])],
  planOverlays: [DetectPlan],
  // The model assistant's scan tools (S3): the desktop's only, left out of the web build with the assistant.
  assistant: import.meta.env.VITE_ENGINE !== 'worker' ? scanAssistant : undefined,
  propertySections: [{ id: 'scanDeviation', label: 'Scan', classes: ['*'], shows: checked, component: ScanSection }],
};

export default scan;
