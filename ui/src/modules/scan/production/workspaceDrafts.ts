import { create } from 'zustand'

// Per-window only. Never write unsent instructions to the project,
// browser storage or the AI task log. A remount of the editor keeps this store.
type TextMap=Record<string,string>
type Update=(update:(previous:TextMap)=>TextMap)=>void
interface Drafts {
  notes:TextMap; setNotes:Update
  commissions:TextMap; setCommissions:Update
}
export const useWorkspaceDrafts=create<Drafts>(set=>({
  notes:{},commissions:{},
  setNotes:update=>set(s=>({notes:update(s.notes)})),
  setCommissions:update=>set(s=>({commissions:update(s.commissions)})),
}))
