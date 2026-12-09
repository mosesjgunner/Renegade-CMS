import { describe, expect, it } from 'vitest'

import {
  postSignInPath,
  signInRequiredUrl,
  validateSignInReturnPath,
} from '../../src/modules/identity/sign-in-return'

describe('validateSignInReturnPath', () => {
  it('accepts a same-origin absolute path', () => {
    expect(validateSignInReturnPath('/admin')).toBe('/admin')
    expect(validateSignInReturnPath('/admin/posts?status=draft#top')).toBe(
      '/admin/posts?status=draft#top',
    )
    expect(validateSignInReturnPath('/')).toBe('/')
  })

  it('rejects protocol-relative and absolute URLs (open redirect)', () => {
    expect(validateSignInReturnPath('//evil.com')).toBeNull()
    expect(validateSignInReturnPath('//evil.com/admin')).toBeNull()
    expect(validateSignInReturnPath('https://evil.com')).toBeNull()
    expect(validateSignInReturnPath('http://evil.com/admin')).toBeNull()
  })

  it('rejects backslash smuggling', () => {
    expect(validateSignInReturnPath('/\\evil.com')).toBeNull()
    expect(validateSignInReturnPath('/admin\\@evil.com')).toBeNull()
  })

  it('rejects whitespace and control characters', () => {
    expect(validateSignInReturnPath('/admin path')).toBeNull()
    expect(validateSignInReturnPath('/admin\tpath')).toBeNull()
    expect(validateSignInReturnPath('/admin\npath')).toBeNull()
    expect(validateSignInReturnPath(' /admin')).toBeNull()
  })

  it('rejects empty and relative values', () => {
    expect(validateSignInReturnPath('')).toBeNull()
    expect(validateSignInReturnPath('admin')).toBeNull()
    expect(validateSignInReturnPath('admin/posts')).toBeNull()
  })

  it('rejects non-string inputs', () => {
    expect(validateSignInReturnPath(undefined)).toBeNull()
    expect(validateSignInReturnPath(null)).toBeNull()
    expect(validateSignInReturnPath(42)).toBeNull()
    expect(validateSignInReturnPath(['/admin'])).toBeNull()
    expect(validateSignInReturnPath({ path: '/admin' })).toBeNull()
  })
})

describe('signInRequiredUrl', () => {
  it('builds the reason URL with a validated, encoded next path', () => {
    expect(signInRequiredUrl('/admin')).toBe('/login?reason=signin-required&next=%2Fadmin')
    expect(signInRequiredUrl('/admin/posts?status=draft')).toBe(
      '/login?reason=signin-required&next=%2Fadmin%2Fposts%3Fstatus%3Ddraft',
    )
  })

  it('omits next when the path is missing or unsafe', () => {
    expect(signInRequiredUrl()).toBe('/login?reason=signin-required')
    expect(signInRequiredUrl('//evil.com')).toBe('/login?reason=signin-required')
    expect(signInRequiredUrl('https://evil.com')).toBe('/login?reason=signin-required')
  })
})

describe('postSignInPath', () => {
  it('returns the validated next path', () => {
    expect(postSignInPath('/admin/media')).toBe('/admin/media')
  })

  it('falls back to the default destination for unsafe or missing values', () => {
    expect(postSignInPath('//evil.com')).toBe('/admin')
    expect(postSignInPath('https://evil.com')).toBe('/admin')
    expect(postSignInPath('/\\evil.com')).toBe('/admin')
    expect(postSignInPath('')).toBe('/admin')
    expect(postSignInPath(undefined)).toBe('/admin')
    expect(postSignInPath(null)).toBe('/admin')
  })
})
