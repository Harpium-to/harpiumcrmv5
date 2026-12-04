import { describe, expect, it } from 'vitest'

import { isOnNovoPage, matchPages, novoHref, orTerm, searchAll } from './index'

describe('novo', () => {
  it('links each kind to the page with its form', () => {
    expect(novoHref('contato')).toBe('/contacts?novo=contato')
    expect(novoHref('tarefa')).toBe('/dashboard?tab=tarefas&novo=tarefa')
  })

  it('knows when the form is already on screen', () => {
    expect(isOnNovoPage('negocio', '/pipelines', null)).toBe(true)
    expect(isOnNovoPage('tarefa', '/dashboard', 'tarefas')).toBe(true)
    expect(isOnNovoPage('tarefa', '/dashboard', null, 'meu-dia')).toBe(false)
    expect(isOnNovoPage('horario', '/inbox', null)).toBe(false)
  })
})

describe('search text', () => {
  it('lets no PostgREST syntax through', () => {
    expect(orTerm('ana,id.eq.1)')).toBe('ana id.eq.1')
    expect(orTerm('  joão*  ')).toBe('joão')
  })

  it('finds screens by any word, accents aside', () => {
    const pages = ['Caixa de entrada', 'Relatórios', 'Contatos']
    expect(matchPages(pages, 'relat', (p) => p)).toEqual(['Relatórios'])
    expect(matchPages(pages, 'entr', (p) => p)).toEqual(['Caixa de entrada'])
    expect(matchPages(pages, '', (p) => p)).toEqual([])
  })

  it('does not ask the database for less than two letters', async () => {
    const db = { from: () => { throw new Error('no query expected') } }
    expect(await searchAll(db as never, 'acc', 'a')).toEqual({ contatos: [], negocios: [], tarefas: [] })
  })
})
