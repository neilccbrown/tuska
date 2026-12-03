import { describe, expect, it } from 'vitest'
import { en } from '../../src/i18n/en'
import { fr } from '../../src/i18n/fr'
import { detectLocale, LOCALES, translate } from '../../src/i18n'

describe('translate', () => {
  it('uses the language when it has the key and English when it does not', () => {
    expect(translate('fr', 'common.close')).toBe('Fermer')
    expect(translate('fr', 'settings.prompt.upload')).toBe(en['settings.prompt.upload'])
    expect(translate('xx', 'common.close')).toBe('Close')
  })
  it('fills placeholders and leaves unknown ones alone', () => {
    expect(translate('en', 'settings.override', { project: 'Strype' })).toBe('Override in this project: Strype')
    expect(translate('fr', 'settings.override', { project: 'Strype' })).toBe('Remplacer dans ce projet : Strype')
    expect(translate('en', 'settings.override')).toBe('Override in this project: {project}')
  })
  it('only translates keys that exist in English, with the same placeholders', () => {
    for (const [key, text] of Object.entries(fr)) {
      expect(key in en, key).toBe(true)
      const names = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort()
      expect(names(text!), key).toEqual(names(en[key as keyof typeof en]))
    }
  })
})

describe('detectLocale', () => {
  it('prefers a saved choice, then the browser language, then English', () => {
    expect(detectLocale('fr', ['en-GB'])).toBe('fr')
    expect(detectLocale(null, ['de-DE', 'fr-CA'])).toBe('fr')
    expect(detectLocale('klingon', ['de'])).toBe('en')
    expect(detectLocale(undefined)).toBe('en')
  })
  it('lists English first', () => { expect(LOCALES[0].code).toBe('en') })
})
