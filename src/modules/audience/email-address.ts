/** Canonical channel keys are deliberately small: provider ids never become identity. */
export function normalizeEmailAddress(value: string) {
  const email = value.normalize('NFKC').trim().toLocaleLowerCase('en-US')
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email) || email.length > 254)
    throw new Error('Enter a valid email address.')
  return email
}
