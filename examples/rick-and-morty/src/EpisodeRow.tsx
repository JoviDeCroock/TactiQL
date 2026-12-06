import type { Episode } from './graphql';

export function EpisodeRow({ episode }: { episode: Episode }) {
  return (
    <li>
      <a href={`#/episode/${episode.id}`}>
        {episode.episode} {episode.name}
      </a>
    </li>
  );
}
