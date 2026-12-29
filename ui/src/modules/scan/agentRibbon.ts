import { Cuboid, FileCheck2 } from 'lucide-react';
import type { RibbonTabDef } from '../../platform/module';
import { canSectionSelection, sectionActive, toggleSelectionSection } from './agentSelection';
import { requestAttachment } from './agentState';
import { currentDirectCopy } from './workCopy';

export const agentRibbon:RibbonTabDef = {
  id:'scanAgent',label:'Scan2BIM',order:9,groups:[
    {label:'工程资料',tools:[
      {id:'scanAgent.existing',label:'接入模型',icon:FileCheck2,enabled:()=>!currentDirectCopy(),
        tooltip:'关联已保存的模型和工程点云，在独立副本上修订',run:()=>requestAttachment()},
    ]},
    {label:'视图',shown:()=>!!currentDirectCopy(),tools:[
      {id:'scanAgent.sectionSelection',label:'剖切所选',icon:Cuboid,enabled:canSectionSelection,lit:sectionActive,
        tooltip:'临时剖切所选构件及附近点云，再次点击恢复',run:toggleSelectionSection},
    ]},
  ],
};
