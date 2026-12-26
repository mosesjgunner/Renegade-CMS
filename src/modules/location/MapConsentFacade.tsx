'use client'
import { useState } from 'react'

export function isGoogleMapEmbedUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false
  try {
    const url = new URL(value)
    return (
      url.origin === 'https://www.google.com' &&
      url.pathname === '/maps/embed/v1/place' &&
      !url.username &&
      !url.password &&
      !url.hash &&
      [...url.searchParams.keys()].length === 2 &&
      url.searchParams.getAll('key').length === 1 &&
      url.searchParams.getAll('q').length === 1 &&
      /^AIza[A-Za-z0-9_-]{30,50}$/.test(url.searchParams.get('key') ?? '') &&
      !!url.searchParams.get('q')
    )
  } catch {
    return false
  }
}
export function MapConsentFacade({ src, address }: { src: string; address: string }) {
  const [loaded, setLoaded] = useState(false)
  if (!isGoogleMapEmbedUrl(src)) return null
  return (
    <div className="rg-map" style={{ minHeight: 240 }}>
      {loaded ? (
        <>
          <iframe
            title={'Google Maps: ' + address}
            src={src}
            width="100%"
            height="240"
            sandbox="allow-scripts allow-same-origin allow-popups"
            referrerPolicy="strict-origin-when-cross-origin"
            loading="lazy"
            style={{ border: 0 }}
          />
          <button type="button" onClick={() => setLoaded(false)}>
            Hide map
          </button>
        </>
      ) : (
        <>
          <p>
            Google Maps is optional. Opening it sends a request to Google. Your address and
            directions remain available without it.
          </p>
          <button type="button" onClick={() => setLoaded(true)}>
            Load Google Maps
          </button>
        </>
      )}
    </div>
  )
}
