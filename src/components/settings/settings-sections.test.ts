import { describe, expect, it } from 'vitest'

import { canSeeSection, resolveSection, visibleSections } from './settings-sections'

describe('settings by role (C8)', () => {
  it('gives an agent only their own sections', () => {
    expect(visibleSections('agent')).toEqual([
      'overview',
      'profile',
      'security',
      'appearance',
      'avisos',
      'extensao',
      'quick-replies',
      'fields',
      'assistente',
    ])
    expect(visibleSections('viewer')).toEqual(visibleSections('agent'))
  })

  it('gives an admin every section, the AI shortcut included', () => {
    expect(visibleSections('admin')).toContain('ia')
    expect(visibleSections('owner')).toEqual(visibleSections('admin'))
    expect(visibleSections('admin')).toHaveLength(20)
  })

  it("hides the CRM's sections when the role is unknown", () => {
    expect(canSeeSection('whatsapp', null)).toBe(false)
    expect(canSeeSection('profile', null)).toBe(true)
  })

  it('still resolves old links', () => {
    expect(resolveSection('tags')).toBe('fields')
    expect(resolveSection('ia')).toBe('ia')
    expect(resolveSection('nada')).toBe('overview')
  })
})
