import { describe, expect, it } from 'vitest'
import { en } from '../../src/i18n/en'
import { de } from '../../src/i18n/de'
import { fr } from '../../src/i18n/fr'
import { detectLocale, LOCALES, translate } from '../../src/i18n'

describe('translate', () => {
  it('uses the language when it has the key and English when it does not', () => {
    expect(translate('fr', 'common.close')).toBe('Fermer')
    expect(translate('fr', 'settings.prompt.upload')).toBe('Prompt du bouton Téléverser')
    expect(translate('xx', 'common.close')).toBe('Close')
  })
  it('fills placeholders and leaves unknown ones alone', () => {
    expect(translate('en', 'settings.override', { project: 'Strype' })).toBe('Override in this project: Strype')
    expect(translate('fr', 'settings.override', { project: 'Strype' })).toBe('Remplacer dans ce projet : Strype')
    expect(translate('en', 'settings.override')).toBe('Override in this project: {project}')
  })
  it.each([['fr', fr], ['de', de]])('%s only translates keys that exist in English, with the same placeholders', (_code, messages) => {
    for (const [key, text] of Object.entries(messages)) {
      expect(key in en, key).toBe(true)
      const names = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort()
      expect(names(text!), key).toEqual(names(en[key as keyof typeof en]))
    }
  })
  it.each([['fr', fr], ['de', de]])('%s is complete', (_code, messages) => { expect(Object.keys(messages).sort()).toEqual(Object.keys(en).sort()) })
})

describe('detectLocale', () => {
  it('prefers a saved choice, then the browser language, then English', () => {
    expect(detectLocale('fr', ['en-GB'])).toBe('fr')
    expect(detectLocale(null, ['ja-JP', 'fr-CA'])).toBe('fr')
    expect(detectLocale(null, ['de-DE'])).toBe('de')
    expect(detectLocale('klingon', ['ja'])).toBe('en')
    expect(detectLocale(undefined)).toBe('en')
  })
  it('lists English first', () => { expect(LOCALES[0].code).toBe('en') })
})

describe('the coding agents', () => {
  it('each has install instructions to link to, and a message for being missing and for being signed out', async () => {
    const { HARNESSES } = await import('../../electron/agentEvents')
    for (const [id, h] of Object.entries(HARNESSES)) {
      expect(h.installUrl, id).toMatch(/^https:\/\//)
      expect(en[`agent.missing.${id}` as keyof typeof en], id).toContain(h.binEnv)
      expect(en[`agent.signed-out.${id}` as keyof typeof en], id).toBeTruthy()
    }
    expect(new Set(Object.values(HARNESSES).map((h) => h.installUrl)).size).toBe(Object.keys(HARNESSES).length)
  })
})
