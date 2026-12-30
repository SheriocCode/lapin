import { isDeepStrictEqual } from 'node:util'

type Row = { id: string } & Record<string, unknown>
type Group = 'nodes' | 'relations'
type Graph = Record<Group, Row[]>
const classes = {
  nodes: ['LapinSolidType', 'IfcBuildingElementProxy', 'IfcWall', 'IfcPipeSegment',
    'IfcDistributionSystem', 'IfcBuilding', 'IfcBuildingStorey'],
  relations: ['IfcRelDefinesByType', 'IfcRelServicesBuildings', 'IfcRelAssignsToGroup',
    'IfcRelContainedInSpatialStructure', 'IfcRelAggregates'],
} as const
type Field = 'added' | 'removed' | 'type' | 'class' | 'props' | 'def' | 'predefinedType'
  | 'relating' | 'related' | 'unknown'
type Difference = {
  stage: 'reopen' | 'rollback' | 'unknown'
  group: Group | 'unknown'
  category: typeof classes[Group][number] | 'unknown'
  field: Field
  count: number
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function snapshot(doc: unknown): Graph | undefined {
  if (!record(doc)) return
  function rows(value: unknown) {
    if (!Array.isArray(value)) return
    const copy = [...value]
    if (!copy.every((r): r is Row => record(r) && typeof r.id === 'string')) return
    return copy.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  }
  const nodes = rows(doc.nodes)
  const relations = rows(doc.relations)
  if (nodes && relations) return { nodes, relations }
}

function changed(a: Record<string, unknown>, b: Record<string, unknown>, key: string) {
  return Object.hasOwn(a, key) !== Object.hasOwn(b, key) || !isDeepStrictEqual(a[key], b[key])
}

// Count each affected row once per field family. Never copy input keys into the report.
function fields(group: Group, a: Row, b: Row) {
  const result = new Set<Field>()
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!changed(a, b, key)) continue
    if (group === 'relations' && (key === 'class' || key === 'relating' || key === 'related')) {
      result.add(key)
    } else if (group === 'nodes' && (key === 'type' || key === 'predefinedType')) {
      result.add(key)
    } else if (key === 'props') {
      const left = a.props, right = b.props
      if (record(left) && record(right) && changed(left, right, 'def')) {
        result.add('def')
        const keys = [...Object.keys(left), ...Object.keys(right)]
        if (keys.some(k => k !== 'def' && changed(left, right, k))) result.add('props')
      } else result.add('props')
    } else result.add('unknown')
  }
  if (!result.size) result.add('unknown')
  return result
}

export function compareB4Graphs(before: unknown, after: unknown, phase: unknown = 'reopen') {
  const stage = phase === 'reopen' || phase === 'rollback' ? phase : 'unknown'
  const fallback: Difference[] = [{ stage, group: 'unknown', category: 'unknown', field: 'unknown', count: 1 }]
  const differences: Difference[] = []
  let left, right
  try {
    left = snapshot(before)
    right = snapshot(after)
    if (!left || !right) return { matches: false, differences: fallback }
    if (isDeepStrictEqual(right, left)) return { matches: true, differences }
  } catch {
    return { matches: false, differences: fallback }
  }

  // Only inspect a confirmed mismatch. Pair repeated IDs in stable occurrence order.
  try {
    for (const group of ['nodes', 'relations'] as const) {
      const count = (row: Row, field: Field) => {
        const kind = group === 'nodes' ? row.type : row.class
        const category = classes[group].find(c => c === kind) ?? 'unknown'
        const prior = differences.find(d => d.group === group && d.category === category && d.field === field)
        if (prior) prior.count++
        else differences.push({ stage, group, category, field, count: 1 })
      }
      let i = 0, j = 0
      while (i < left[group].length || j < right[group].length) {
        const a = left[group][i], b = right[group][j]
        if (!b || (a && a.id < b.id)) {
          count(a, 'removed')
          i++
        } else if (!a || b.id < a.id) {
          count(b, 'added')
          j++
        } else {
          if (!isDeepStrictEqual(a, b)) for (const field of fields(group, a, b)) count(a, field)
          i++
          j++
        }
      }
    }
  } catch {
    return { matches: false, differences: fallback }
  }
  return { matches: false, differences: differences.length ? differences : fallback }
}
