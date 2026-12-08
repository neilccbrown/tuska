/**
 * Lays out the lines-and-dots graph beside a commit list. Each commit is a row; a "lane" is a column holding a line
 * that is waiting to reach a particular commit further down.
 */

/** A line within one row, from lane `from` to lane `to`. */
export interface GraphLine {
  from: number
  to: number
  /** 'top' runs from the row's top edge to its middle, 'bottom' from the middle down, 'full' right through. */
  part: 'top' | 'bottom' | 'full'
  color: number
}
export interface GraphRow { lane: number; color: number; lines: GraphLine[] }
export interface Graph { rows: GraphRow[]; /** The number of lanes the widest row needs. */ width: number }

/** `commits` must list every child before its parents. Parents that are not listed get a line off the bottom. */
export function layoutGraph(commits: readonly { sha: string; parents: readonly string[] }[]): Graph {
  const lanes: ({ sha: string; color: number } | undefined)[] = []
  let colors = 0
  let width = 0
  const free = () => { const i = lanes.findIndex((l) => !l); return i < 0 ? lanes.length : i }

  const rows = commits.map(({ sha, parents }): GraphRow => {
    const waiting = lanes.findIndex((l) => l?.sha === sha)
    const lane = waiting < 0 ? free() : waiting // nothing waiting: the tip of a branch
    const color = lanes[lane]?.color ?? colors++
    const lines: GraphLine[] = []
    lanes.forEach((l, i) => {
      if (!l) return
      if (l.sha !== sha) return lines.push({ from: i, to: i, part: 'full', color: l.color })
      lines.push({ from: i, to: lane, part: 'top', color: l.color })
      lanes[i] = undefined
    })

    parents.forEach((parent, n) => {
      // The first parent carries on down this lane. A merged-in one joins a line already heading there, if any.
      let to = n === 0 ? lane : lanes.findIndex((l) => l?.sha === parent)
      if (to < 0) to = free()
      lanes[to] ??= { sha: parent, color: n === 0 ? color : colors++ }
      lines.push({ from: lane, to, part: 'bottom', color: lanes[to]!.color })
    })

    width = Math.max(width, lane + 1, ...lines.map((l) => Math.max(l.from, l.to) + 1))
    while (lanes.length && !lanes[lanes.length - 1]) lanes.pop()
    return { lane, color, lines }
  })
  return { rows, width }
}
