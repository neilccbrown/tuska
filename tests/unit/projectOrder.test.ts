import { describe, expect, it } from 'vitest'
import { moveProject } from '../../src/model/projectOrder'
import type { Project } from '../../src/model/types'

const projects = (...ids: string[]) => ids.map((id) => ({ id, tasks: [] }) as unknown as Project)
const order = (ps: Project[]) => ps.map((p) => p.id).join('')

describe('moveProject', () => {
  it('moves a project down, before and after', () => {
    const ps = projects('a', 'b', 'c')
    expect(moveProject(ps, 'a', 'c', false)).toBe(true)
    expect(order(ps)).toBe('bac')
    expect(moveProject(ps, 'b', 'c', true)).toBe(true)
    expect(order(ps)).toBe('acb')
  })
  it('moves a project up, before and after', () => {
    const ps = projects('a', 'b', 'c')
    moveProject(ps, 'c', 'a', false)
    expect(order(ps)).toBe('cab')
    moveProject(ps, 'b', 'c', true)
    expect(order(ps)).toBe('cba')
  })
  it('can move to the very top and the very bottom', () => {
    const ps = projects('a', 'b', 'c')
    moveProject(ps, 'c', 'a', false)
    expect(order(ps)).toBe('cab')
    moveProject(ps, 'c', 'b', true)
    expect(order(ps)).toBe('abc')
  })
  it('reports no change when the project would stay where it is', () => {
    const ps = projects('a', 'b', 'c')
    expect(moveProject(ps, 'a', 'b', false)).toBe(false)
    expect(moveProject(ps, 'b', 'a', true)).toBe(false)
    expect(moveProject(ps, 'b', 'b', true)).toBe(false)
    expect(order(ps)).toBe('abc')
  })
  it('ignores unknown ids', () => {
    const ps = projects('a', 'b')
    expect(moveProject(ps, 'x', 'a', false)).toBe(false)
    expect(moveProject(ps, 'a', 'x', false)).toBe(false)
    expect(order(ps)).toBe('ab')
  })
  it('keeps the same project objects, mutating the array in place', () => {
    const ps = projects('a', 'b')
    const [a] = ps
    moveProject(ps, 'a', 'b', true)
    expect(ps[1]).toBe(a)
  })
})
