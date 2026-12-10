import { beforeEach, describe, expect, it } from 'vitest'
import { verification, verificationFor } from '../../src/model/settings'

beforeEach(() => { verification.value = { enabled: true, text: '' } })

describe('verificationFor', () => {
  it('is undefined (the built-in wording) while the text is blank or only whitespace', () => {
    expect(verificationFor()).toBeUndefined()
    verification.value.text = '  \n '
    expect(verificationFor()).toBeUndefined()
  })
  it('is the user\'s own wording, trimmed, once they have written some', () => {
    verification.value.text = '  Add a "## Verification" section.  '
    expect(verificationFor()).toBe('Add a "## Verification" section.')
  })
  it('is false when the request is switched off, whatever the text says', () => {
    verification.value = { enabled: false, text: 'my wording' }
    expect(verificationFor()).toBe(false)
  })
})
