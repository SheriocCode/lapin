import { GitBranch, MessagesSquare, Bot, Archive, Box, BoxSelect, Copy, Crosshair, Cuboid, Ruler, Download, FileCheck2, FilePlus2, FolderOpen, History, ListChecks, Play, RotateCw, ScanLine, ScanSearch, UsersRound, Workflow } from 'lucide-react';
import type { RibbonTabDef, ToolDef } from '../../platform/module';
import { canMeasure, canSectionSelection, measureSelection, sectionActive, toggleSelectionSection } from './agentSelection';
import { workflowView, useAstraDock, showAstra, showHistory, showCodex, commandScan, scanPage, type AgentCommand } from './agentState';
import { useUi } from '../../app/store';
import { currentDirectCopy, currentWorkCopy } from './workCopy';

const inModel = () => !scanPage(useUi.getState().view) && !!currentDirectCopy();
const inTasks = () => !inModel();
const workflowTools = () => workflowView(useUi.getState().view) ||
  (!!currentWorkCopy() && !useAstraDock.getState().directTask && !scanPage(useUi.getState().view));

const button=(id:AgentCommand,label:string,icon:ToolDef['icon'],tooltip:string):ToolDef=>({
  id:'scanAgent.'+id, label, icon, tooltip, run:()=>commandScan(id),
});
const ribbon:RibbonTabDef = {
  id:'scanAgent',label:'Scan2BIM',order:9,groups:[
    {label:'工程协作',shown:inModel,tools:[
      {id:'scanAgent.revise',label:'Astra 修订',icon:Bot,tooltip:'结合当前工程、点云与选中构件提出修改',run:showAstra},
      {id:'scanAgent.history',label:'任务与修订',icon:GitBranch,tooltip:'查看来源、进度和其他可打开的工作副本',run:showHistory},
      {id:'scanAgent.ask',label:'快速问答',icon:MessagesSquare,tooltip:'使用当前视图和选择向 Codex 提问',run:showCodex},
    ]},
    {label:'开始建模',shown:inTasks,tools:[
      button('commission','Astra 建模',Bot,'用自然语言委托 Astra 从点云创建可编辑工程'),
      button('existing','接入工程',FileCheck2,'关联当前已保存的 Lapin 工程与点云，在独立副本上继续修订或运行复测'),
      {id:'scanAgent.codex',label:'快速问答',icon:MessagesSquare,tooltip:'结合当前选择提问、复测或预览修改',run:showCodex},
    ]},
    {label:'点云',tools:[
      button('sources','点云项目',FolderOpen,'导入、切换点云与管理本机索引'),
      button('new','新建任务',FilePlus2,'在三维视口中向 Astra 描述建模目标'),
      button('task','任务详情',ScanLine,'在右侧查看当前任务的委托要求、进度和交付说明'),
      button('versions','正式版本',History,'查看经人工确认的正式版本与审查记录'),
    ]},
    {label:'建模范围',shown:workflowTools,tools:[
      button('selection','取所选范围',Crosshair,'用当前工作副本所选构件的外包框另起点云任务'),
      button('section','取剖切框',BoxSelect,'用三维剖切框的世界坐标范围创建任务'),
    ]},
    {label:'视图',shown:()=>inModel()||!useAstraDock.getState().directTask,tools:[
      {id:'scanAgent.sectionSelection',label:'剖切所选',icon:Cuboid,enabled:canSectionSelection,lit:sectionActive,
        tooltip:'在工作副本的默认三维视图中临时剖切所选构件及附近点云。再次点击恢复全图，已有剖切框会保留。',run:toggleSelectionSection},
    ]},
    {label:'编排',shown:workflowTools,tools:[
      button('flow','工作流',Workflow,'编排节点并设置检测、建模和复测参数'),
      button('templates','模板',Archive,'保存或复用工作流'),
      button('copy','复制任务',Copy,'保留原记录，用相同参数开启新任务'),
      button('run','运行流程',Play,'按已设置的范围与工作流建模，完成后提交独立草稿'),
    ]},
    {label:'模型',shown:workflowTools,tools:[
      button('review','草稿审查',ListChecks,'逐项核对点云偏差和构件属性，修订、退回或批准'),
      button('inspect','复核所选',ScanSearch,'在草稿中定位当前选中的 Lapin 构件'),
      button('edit','编辑副本',Box,'在本项目窗口中打开可保存的 Lapin 工作副本'),
      {id:'scanAgent.measure',label:'现场复测',icon:Ruler,enabled:canMeasure,
        tooltip:'在三维视图中选择实体构件，对照已就绪的可见点云检查偏差。结果仅供本次核对。',run:measureSelection},
      button('recheck','保存并复测',RotateCw,'保存工作副本，再与原始点云比对并提交新草稿'),
    ]},
    {label:'交付',shown:workflowTools,tools:[
      button('export','导出草稿',Download,'导出 Lapin、IFC 与复测报告'),
    ]},
    {label:'智能体',shown:workflowTools,tools:[button('team','团队与工具',UsersRound,'管理角色与建模工具权限')]},
  ],
};

// The command registry also lists tools from hidden groups (shortcuts and Ctrl+K).
export const agentRibbon: RibbonTabDef = {
  ...ribbon,
  groups: ribbon.groups.map(group => group.shown !== workflowTools ? group : {
    ...group,
    tools: group.tools.map(tool => ({
      ...tool, inPalette: workflowTools,
      enabled: () => workflowTools() && (tool.enabled?.() ?? true),
    })),
  }),
};
