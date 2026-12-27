'use client'

import { useState } from 'react'
import { renderLayout, type PageLayout } from '../public/page-builder'
import type { ResponsivePolicyId } from './contracts'
import {
  designSuggestions,
  suggestNativeDesign,
  type DesignSuggestionId,
} from './design-suggestions'

export function NativeDesignPanel({
  layout,
  canApply,
  responsivePolicy,
  onApply,
}: {
  layout: PageLayout
  canApply: boolean
  responsivePolicy?: ResponsivePolicyId
  onApply: (proposal: PageLayout) => void
}) {
  const [design, setDesign] = useState<DesignSuggestionId>(designSuggestions[0].id)
  const [locked, setLocked] = useState<string[]>([])
  const [selected, setSelected] = useState('')
  const [viewport, setViewport] = useState<'mobile' | 'desktop'>('mobile')
  const [preview, setPreview] = useState<{
    base: PageLayout
    result: ReturnType<typeof suggestNativeDesign>
  } | null>(null)
  const [error, setError] = useState('')
  const currentPreview = preview?.base === layout ? preview.result : null

  function propose(next: DesignSuggestionId) {
    setError('')
    setDesign(next)
    try {
      const ids = new Set(layout.blocks.map((block) => block.id))
      const result = suggestNativeDesign({
        layout,
        design: next,
        lockedBlockIds: locked.filter((id) => ids.has(id)),
        selectedBlockId: selected || undefined,
      })
      setPreview({ base: layout, result })
    } catch (caught) {
      setPreview(null)
      setError(caught instanceof Error ? caught.message : 'Design suggestion unavailable.')
    }
  }

  function nextDesign() {
    const at = designSuggestions.findIndex((option) => option.id === design)
    propose(designSuggestions[(at + 1) % designSuggestions.length].id)
  }

  function clear() {
    setPreview(null)
    setError('')
  }

  return (
    <details className="my-3 rounded border border-stone-300 p-3">
      <summary className="font-semibold cursor-pointer">Suggest a design</summary>
      <p className="mt-2 text-sm">
        Try original native looks before editing. No AI, provider or account required. Preview
        changes without saving; your content and published page stay as they are.
      </p>
      <div className="flex flex-wrap gap-3 mt-3">
        <label className="text-sm">
          <span>Design style</span>{' '}
          <select
            aria-label="Design style"
            value={design}
            onChange={(event) => {
              setDesign(event.target.value as DesignSuggestionId)
              clear()
            }}
          >
            {designSuggestions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span>Scope</span>{' '}
          <select
            aria-label="Design scope"
            value={selected}
            onChange={(event) => {
              setSelected(event.target.value)
              clear()
            }}
          >
            <option value="">All unlocked sections</option>
            {layout.blocks.map((block, index) => (
              <option key={block.id} value={block.id}>
                {index + 1}. {String(block.props.title ?? block.component)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <fieldset className="my-3">
        <legend className="text-sm font-medium">Lock sections you want to keep</legend>
        <div className="max-h-40 overflow-y-auto">
          {layout.blocks.map((block, index) => (
            <label key={block.id} className="block text-sm">
              <input
                type="checkbox"
                checked={locked.includes(block.id)}
                onChange={(event) => {
                  setLocked((previous) =>
                    event.target.checked
                      ? [...previous, block.id]
                      : previous.filter((id) => id !== block.id),
                  )
                  clear()
                }}
              />{' '}
              {index + 1}. {String(block.props.title ?? block.component)}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-secondary text-xs" onClick={() => propose(design)}>
          Preview design
        </button>
        <button type="button" className="btn btn-secondary text-xs" onClick={nextDesign}>
          Try another design
        </button>
        {currentPreview ? (
          <button type="button" className="btn btn-secondary text-xs" onClick={clear}>
            Discard preview
          </button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-sm">
          {error}
        </p>
      ) : null}
      {preview && !currentPreview ? (
        <p role="status">The draft changed. Preview again before applying.</p>
      ) : null}
      {currentPreview ? (
        <div className="mt-3">
          <p role="status" className="text-sm">
            {currentPreview.changedBlockIds.length} sections would change. Nothing saved.
          </p>
          <label className="text-sm">
            Preview width{' '}
            <select
              aria-label="Design preview width"
              value={viewport}
              onChange={(event) => setViewport(event.target.value as typeof viewport)}
            >
              <option value="mobile">Mobile</option>
              <option value="desktop">Desktop</option>
            </select>
          </label>
          <div
            aria-label="Suggested native design preview"
            inert
            style={{
              width: viewport === 'mobile' ? 390 : 1280,
              maxWidth: '100%',
              overflowWrap: 'anywhere',
            }}
          >
            {renderLayout(
              {
                ...currentPreview.proposal,
                // Only the suggested page sections are rendered in this preview.
                // Their original data references, interactivity and published state
                // remain in the proposal; do not activate interaction recipes here.
                blocks: currentPreview.proposal.blocks
                  .filter((block) => currentPreview.changedBlockIds.includes(block.id))
                  .map((block) => ({ ...block, interactions: [] })),
                unknownBlocks: [],
              },
              viewport,
              { responsivePolicy },
            )}
          </div>
          <button
            type="button"
            className="btn btn-primary text-xs mt-2"
            disabled={!canApply || currentPreview.changedBlockIds.length === 0}
            onClick={() => {
              if (!canApply || preview?.base !== layout) return
              onApply({ ...currentPreview.proposal, revision: layout.revision + 1 })
              clear()
            }}
          >
            Use design in draft
          </button>
          <p className="text-xs">
            Changed sections shown; save the draft and review the full page before publishing.
          </p>
        </div>
      ) : null}
    </details>
  )
}
