/**
 * Keyboard mapping for the floating player ("Keyboard and accessibility" in the PRD).
 *
 * Space/K play-pause, Left/Right previous/next paragraph, Escape stop. Up/Down on the speed slider
 * is left to the native range input, and Space on a focused button is left to the browser so the
 * button is never activated twice.
 */

export type PlayerKeyAction = 'toggle' | 'previous' | 'next' | 'stop' | null;

export interface PlayerKeyEventLike {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  target: EventTarget | null;
}

export function isTextEntryTarget(target: EventTarget | null): boolean {
  const element = target instanceof Element ? target : null;
  if (element === null) return false;
  const tag = element.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return element.closest('[contenteditable]:not([contenteditable="false"])') !== null;
}

function tagNameOf(target: EventTarget | null): string {
  return target instanceof Element ? target.tagName : '';
}

export function playerKeyAction(event: PlayerKeyEventLike): PlayerKeyAction {
  if (event.key === 'Escape') return 'stop';
  if (event.altKey === true || event.ctrlKey === true || event.metaKey === true) return null;

  const tag = tagNameOf(event.target);

  if (event.key === ' ' || event.key === 'Spacebar') {
    // Native activation owns Space on controls; the slider uses it for typing too.
    if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || isTextEntryTarget(event.target)) {
      return null;
    }
    return 'toggle';
  }

  if (event.key === 'k' || event.key === 'K') {
    return isTextEntryTarget(event.target) ? null : 'toggle';
  }

  if (event.key === 'ArrowLeft') return tag === 'INPUT' ? null : 'previous';
  if (event.key === 'ArrowRight') return tag === 'INPUT' ? null : 'next';

  return null;
}
