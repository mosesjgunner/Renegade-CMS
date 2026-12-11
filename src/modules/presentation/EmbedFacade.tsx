'use client'

import { useState } from 'react'

import { KitIcon } from './icons'

/**
 * Click-to-load consent facade for approved-provider embeds
 * (SITE-02 PX-05), used by `publisher.custom-embed` and the embed
 * kind of `publisher.video`.
 *
 * Sovereign-first privacy state: the server render contains NO
 * iframe and makes NO third-party request — the approved embed URL
 * (already validated by the media publishing policy) rides in a
 * `data-embed-src` attribute, and the facade states plainly who hosts
 * the video and that nothing loads until the visitor chooses. Only
 * the explicit click swaps in the iframe, with the same sandbox,
 * referrer, and permission attributes the direct embed render used
 * before. A visitor who never clicks never talks to the provider.
 */
export function EmbedFacade({
  src,
  title,
  providerLabel,
}: {
  src: string
  title: string
  providerLabel: string
}) {
  const [loaded, setLoaded] = useState(false)
  if (loaded)
    return (
      <div className="rg-embed">
        <iframe
          src={src}
          title={title}
          sandbox="allow-scripts allow-same-origin allow-presentation"
          loading="lazy"
          referrerPolicy="strict-origin-when-cross-origin"
          allow="encrypted-media; picture-in-picture"
          allowFullScreen
        />
      </div>
    )
  return (
    <div className="rg-embed rg-embed-facade" data-embed-src={src}>
      <button
        type="button"
        className="rg-embed-load"
        aria-label={`Load the ${providerLabel} video: ${title}`}
        onClick={() => setLoaded(true)}
      >
        <KitIcon name="play" size="2rem" />
        <span className="rg-embed-load-label">Play video</span>
      </button>
      <p className="rg-embed-privacy">
        Hosted by {providerLabel}. Nothing is loaded from {providerLabel} until you choose to play
        it.
      </p>
    </div>
  )
}
