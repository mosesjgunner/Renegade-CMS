'use client'

import { useState } from 'react'

import { PodcastPlayer } from '../media/PodcastPlayer'
import type { HydratedAudio } from './contracts'
import { KitIcon } from './icons'

/**
 * Playlist player for `publisher.playlist` (SITE-02 PX-05).
 *
 * The episodes arrive as a server-resolved projection under the
 * episode page's own rules (see `resolvePlaylistBlock`): a
 * members-gated episode is present as a title with `locked: true`
 * and NO audio URL anywhere in this component's props, so the lock
 * is structural, not a rendering choice. The server render and the
 * initial client state agree: the shared PodcastPlayer for the first
 * playable episode, plus the episode list. Selecting an episode swaps
 * the player; locked rows are disabled buttons that explain
 * themselves. No JavaScript leaves the first episode playable through
 * the same PodcastPlayer markup.
 */
export function PlaylistPlayer({
  title,
  episodes,
}: {
  title: string
  episodes: readonly HydratedAudio[]
}) {
  const firstPlayable = episodes.findIndex((episode) => !episode.locked && episode.src)
  const [current, setCurrent] = useState(firstPlayable)
  const active = current >= 0 ? episodes[current] : undefined

  return (
    <div className="rg-playlist">
      {active?.src ? (
        <PodcastPlayer
          key={active.src}
          title={active.title}
          src={active.src}
          type={active.mimeType ?? 'audio/mpeg'}
          chapters={active.chapters ?? []}
        />
      ) : (
        <p data-playlist-empty>No playable episode is available in this playlist yet.</p>
      )}
      <ol className="rg-playlist-items" aria-label={`Episodes in ${title}`}>
        {episodes.map((episode, index) => {
          const playable = !episode.locked && Boolean(episode.src)
          return (
            <li key={`${episode.title}:${index}`} className="rg-playlist-item">
              <button
                type="button"
                className="rg-playlist-select"
                disabled={!playable}
                aria-current={index === current ? 'true' : undefined}
                onClick={() => setCurrent(index)}
              >
                <span className="rg-playlist-episode-title">{episode.title}</span>
                {episode.locked ? (
                  <span className="rg-playlist-locked">
                    <KitIcon name="lock" size="1rem" /> Members only
                  </span>
                ) : null}
              </button>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
