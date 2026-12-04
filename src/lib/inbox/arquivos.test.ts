import { describe, expect, it } from 'vitest'

import { EMOJIS, kindForFile } from './arquivos'

describe('kindForFile', () => {
  it('sends a pasted screenshot as an image, a PDF as a document, a video as a video', () => {
    expect(kindForFile({ type: 'image/png', name: 'image.png' })).toBe('image')
    expect(kindForFile({ type: 'application/pdf' })).toBe('document')
    expect(kindForFile({ type: 'video/mp4' })).toBe('video')
  })

  it('refuses what WhatsApp would not take, and falls back to the name', () => {
    expect(kindForFile({ type: 'image/gif' })).toBeNull()
    expect(kindForFile({ type: 'application/zip' })).toBeNull()
    expect(kindForFile({ type: '', name: 'Proposta.PDF' })).toBe('document')
    expect(kindForFile({ type: '', name: 'sem-extensao' })).toBeNull()
  })

  it('has no repeated emoji', () => {
    expect(new Set(EMOJIS).size).toBe(EMOJIS.length)
  })
})
