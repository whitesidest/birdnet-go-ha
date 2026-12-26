/**
 * Only one clip plays at a time across all cards (architecture.md §17.5).
 * A player claims playback when it starts; whoever held it is paused.
 */
export interface Pausable {
  pause(): void;
}

let active: Pausable | null = null;

/** Make `player` the one that plays, pausing the previous one. */
export function claimPlayback(player: Pausable): void {
  if (active && active !== player) active.pause();
  active = player;
}

/** Give playback up (the clip ended, or the player went away). */
export function releasePlayback(player: Pausable): void {
  if (active === player) active = null;
}

/** The player that currently holds playback, if any. */
export function activePlayback(): Pausable | null {
  return active;
}
