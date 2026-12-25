import { Archive, Box, BoxSelect, Copy, Crosshair, Cuboid, Ruler, Download, FileCheck2, FilePlus2, FolderOpen, History, ListChecks, Play, RotateCw, ScanLine, ScanSearch, UsersRound, Workflow } from 'lucide-react';
import type { RibbonTabDef, ToolDef } from '../../platform/module';
import { canMeasure, canSectionSelection, measureSelection, sectionActive, toggleSelectionSection, watchSelectionTools } from './agentSelection';
import { agentsEnabled, commandScan, type AgentCommand } from './agentState';

if (agentsEnabled) {
  const dispose = watchSelectionTools();
  import.meta.hot?.dispose(dispose);
}

const button=(id:AgentCommand,label:string,icon:ToolDef['icon'],tooltip:string):ToolDef=>({
  id:'scanAgent.'+id, label, icon, tooltip, run:()=>commandScan(id),
});
export const agentRibbon:RibbonTabDef = {
  id:'scanAgent',label:'Scan2BIM',order:9,groups:[
    {label:'点云',tools:[
      button('sources','点云项目',FolderOpen,'导入、切换点云与管理本机索引'),
      button('new','新建任务',FilePlus2,'指定建模范围和要求，提交给 Agent'),
      button('existing','接入工程',FileCheck2,'复测当前已保存的 Lapin 工程副本。工程需要关联本项目的原始点云'),
      button('task','任务记录',ScanLine,'查看当前任务、点云和建模进度'),
    ]},
    {label:'建模范围',tools:[
      button('selection','取所选范围',Crosshair,'用当前工作副本所选构件的外包框另起点云任务'),
      button('section','取剖切框',BoxSelect,'用三维剖切框的世界坐标范围创建任务'),
      {id:'scanAgent.sectionSelection',label:'剖切所选',icon:Cuboid,enabled:canSectionSelection,lit:sectionActive,
        tooltip:'在工作副本的默认三维视图中临时剖切所选构件及附近点云。再次点击恢复全图，已有剖切框会保留。',run:toggleSelectionSection},
    ]},
    {label:'编排',tools:[
      button('flow','工作流',Workflow,'编排节点并设置检测、建模和复测参数'),
      button('templates','模板',Archive,'保存或复用工作流'),
      button('copy','复制任务',Copy,'保留原记录，用相同参数开启新任务'),
      button('run','运行流程',Play,'按已设置的范围与工作流建模，完成后提交独立草稿'),
    ]},
    {label:'模型',tools:[
      button('review','草稿审查',ListChecks,'逐项核对点云偏差和构件属性，修订、退回或批准'),
      button('inspect','复核所选',ScanSearch,'在草稿中定位当前选中的 Lapin 构件'),
      button('edit','编辑副本',Box,'在本项目窗口中打开可保存的 Lapin 工作副本'),
      {id:'scanAgent.measure',label:'现场复测',icon:Ruler,enabled:canMeasure,
        tooltip:'在三维视图中选择实体构件，对照已就绪的可见点云检查偏差。结果仅供本次核对。',run:measureSelection},
      button('recheck','保存并复测',RotateCw,'保存工作副本，再与原始点云比对并提交新草稿'),
    ]},
    {label:'交付',tools:[
      button('export','导出草稿',Download,'导出 Lapin、IFC 与复测报告'),
      button('versions','正式版本',History,'查看所有经人工审查的正式版本'),
    ]},
    {label:'智能体',tools:[button('team','团队与工具',UsersRound,'管理角色与建模工具权限')]},
  ],
};
