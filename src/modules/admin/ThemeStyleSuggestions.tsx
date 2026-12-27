'use client'

import { useState } from 'react'
import {
  suggestThemeStyle,
  themeStyleSuggestions,
  type ThemeStyleSuggestionId,
} from '../presentation/theme-style-suggestions'
import { tokenDefaults, type DesignTokens } from '../presentation/tokens'

export function ThemeStyleSuggestions({
  tokens,
  disabled,
  onUse,
}: {
  tokens: string
  disabled: boolean
  onUse: (value: string) => void
}) {
  const [choice, setChoice] = useState<ThemeStyleSuggestionId>(themeStyleSuggestions[0].id)
  const [lockColors, setLockColors] = useState(false)
  const [lockTypography, setLockTypography] = useState(false)
  const [proposal, setProposal] = useState<{ source: string; value: DesignTokens } | null>(null)
  const [error, setError] = useState('')
  const current = proposal?.source === tokens ? proposal.value : null
  const sample = { ...tokenDefaults, ...current }
  function suggest(id: ThemeStyleSuggestionId) {
    setChoice(id)
    try {
      setProposal({
        source: tokens,
        value: suggestThemeStyle({ current: JSON.parse(tokens), id, lockColors, lockTypography }),
      })
      setError('')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Cannot suggest design tokens.')
      setProposal(null)
    }
  }
  return (
    <details className="my-3 rounded border p-3">
      <summary className="font-semibold cursor-pointer">Suggest a color and font style</summary>
      <p>
        Try original, local design combinations. No AI or account needed. Keep colors or typography
        you already like. These suggestions do not change your live theme.
      </p>
      <label className="block">
        Theme style{' '}
        <select
          value={choice}
          disabled={disabled}
          onChange={(event) => {
            setChoice(event.target.value as ThemeStyleSuggestionId)
            setProposal(null)
          }}
        >
          {themeStyleSuggestions.map(({ id, label }) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        <input
          type="checkbox"
          checked={lockColors}
          onChange={(event) => {
            setLockColors(event.target.checked)
            setProposal(null)
          }}
        />{' '}
        Keep current colors
      </label>
      <label className="block">
        <input
          type="checkbox"
          checked={lockTypography}
          onChange={(event) => {
            setLockTypography(event.target.checked)
            setProposal(null)
          }}
        />{' '}
        Keep current typography
      </label>
      <button type="button" disabled={disabled} onClick={() => suggest(choice)}>
        Preview style
      </button>{' '}
      <button
        type="button"
        disabled={disabled}
        onClick={() =>
          suggest(
            themeStyleSuggestions[
              (themeStyleSuggestions.findIndex((style) => style.id === choice) + 1) %
                themeStyleSuggestions.length
            ].id,
          )
        }
      >
        Try another style
      </button>
      {error ? <p role="alert">{error}</p> : null}
      {current ? (
        <div className="my-3">
          <div
            className="rounded p-4"
            style={{
              background: sample['color.canvas'],
              color: sample['color.ink'],
              fontFamily: sample['typography.body'],
            }}
          >
            <h3
              style={{
                fontFamily: sample['typography.display'],
                fontSize: '1.5rem',
                color: sample['color.ink'],
              }}
            >
              Your own website, your way.
            </h3>
            <p>Preview of the selected canvas, type and accent colors.</p>
            <p
              className="rounded p-3"
              style={{ background: sample['color.surface'], color: sample['color.ink'] }}
            >
              Sample content surface
            </p>
            <span className="block" style={{ color: sample['color.accent'] }}>
              Sample accent link
            </span>
          </div>
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              onUse(JSON.stringify(current, null, 2))
              setProposal(null)
            }}
          >
            Use style in theme draft
          </button>{' '}
          <button type="button" onClick={() => setProposal(null)}>
            Discard style preview
          </button>
          <p>Use the existing Save theme draft and preview controls before activating site-wide.</p>
        </div>
      ) : null}
    </details>
  )
}
