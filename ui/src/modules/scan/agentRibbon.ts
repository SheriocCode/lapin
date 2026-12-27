import { GitBranch, MessagesSquare, Bot, Cuboid, FileCheck2, FilePlus2, FolderOpen, ScanLine } from 'lucide-react';
import type { RibbonTabDef, ToolDef } from '../../platform/module';
import { canSectionSelection, sectionActive, toggleSelectionSection } from './agentSelection';
import { showAstra, showCodex, commandScan, type AgentCommand } from './agentState';
import { currentDirectCopy } from './workCopy';

const inModel = () => !!currentDirectCopy();
const inTasks = () => !inModel();

const button=(id:AgentCommand,label:string,icon:ToolDef['icon'],tooltip:string):ToolDef=>({
  id:'scanAgent.'+id, label, icon, tooltip, run:()=>commandScan(id),
});
export const agentRibbon:RibbonTabDef = {
  id:'scanAgent',label:'Scan2BIM',order:9,groups:[
    {label:'工程协作',shown:inModel,tools:[
      {id:'scanAgent.revise',label:'稿件审查',icon:FileCheck2,tooltip:'核对本稿依据、记录问题和审查结果',run:showAstra},
      {id:'scanAgent.ask',label:'快速问答',icon:MessagesSquare,tooltip:'使用当前视图和选择向 Codex 提问',run:showCodex},
    ]},
    {label:'开始建模',shown:inTasks,tools:[
      button('commission','Astra 建模',Bot,'用自然语言委托 Astra 从点云创建可编辑工程'),
      button('existing','接入工程',FileCheck2,'关联当前已保存的 Lapin 工程与点云，在独立副本上继续修订'),
      {id:'scanAgent.codex',label:'快速问答',icon:MessagesSquare,tooltip:'结合当前选择提问、复测或预览修改',run:showCodex},
    ]},
    {label:'点云',tools:[
      button('sources','点云项目',FolderOpen,'导入、切换点云与管理本机索引'),
      button('new','新建任务',FilePlus2,'在三维视口中向 Astra 描述建模目标'),
      button('task','任务详情',ScanLine,'在右侧查看当前任务的委托要求、进度和交付说明'),
      button('versions','版本图',GitBranch,'查看修订关系和正式版本'),
    ]},
    {label:'视图',shown:inModel,tools:[
      {id:'scanAgent.sectionSelection',label:'剖切所选',icon:Cuboid,enabled:canSectionSelection,lit:sectionActive,
        tooltip:'在工作副本的默认三维视图中临时剖切所选构件及附近点云。再次点击恢复全图，已有剖切框会保留。',run:toggleSelectionSection},
    ]},
  ],
};
