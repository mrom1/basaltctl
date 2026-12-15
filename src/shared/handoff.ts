import type { Measured, Profile } from './settings'

// What GPU handoff does when another program needs the GPU, worked out from what is short. Measured with
// Qwen4-35B-A3B on an RTX 5090 (docs/verified.md): VRAM follows the VRAM reserve alone (Basalt fills the rest
// with its elastic context cache); 8 GB more reserve cost 5% speed, 16 GB more 60% and most of the context.
// RAM follows the requests at once, context, images and conversation cache together: the light settings
// below took 8.4 GB less, and the conversation cache grows with use up to its size.

/** Free VRAM another program should have to grow into, MiB. */
export const VRAM_HEADROOM_MIB = 3072
/** Free RAM to keep, MiB: below it Windows starts paging and everything slows down. */
export const RAM_HEADROOM_MIB = 6144
/** The most extra reserve worth it: beyond this, Basalt gets much slower and loses most of its context. */
export const MAX_EXTRA_RESERVE_MIB = 10240
/** The share of its usual VRAM Basalt must keep for an adjusted start to be worth it. */
export const MIN_VRAM_SHARE = 0.55
/** The light settings for when RAM is short. */
export const LIGHT = { maxRunning: 2, maxContext: 131_072, vision: 'off' as const, conversationCacheMib: 2048 }
/** What the light settings save at least, MiB (measured 8.4 GB; counted low). */
export const LIGHT_RAM_SAVING_MIB = 6144

export interface Snapshot {
  vramFreeMib: number
  ramFreeMib: number
  /** VRAM the program that needs the GPU holds now. */
  programVramMib: number
}

export type Plan =
  | { kind: 'none' }
  | { kind: 'adjust'; changes: Partial<Profile>; summary: string }
  | { kind: 'pause'; why: string }

const gib = (mib: number): string => `${Math.round((mib / 1024) * 10) / 10} GB`
const ceilGib = (mib: number): number => Math.ceil(mib / 1024) * 1024

/** Whether the light settings would make the profile any lighter. */
export function heavierThanLight(p: Profile): boolean {
  return p.maxRunning > LIGHT.maxRunning || p.maxContext > LIGHT.maxContext || p.vision !== 'off' || (p.conversationCacheMib ?? 0) > LIGHT.conversationCacheMib
}

/** The profile with the light settings, keeping what is lighter already. */
export function lighten(p: Profile): Partial<Profile> {
  return {
    maxRunning: Math.min(p.maxRunning, LIGHT.maxRunning),
    maxContext: Math.min(p.maxContext, LIGHT.maxContext),
    vision: 'off',
    conversationCacheMib: p.conversationCacheMib === null ? null : Math.min(p.conversationCacheMib, LIGHT.conversationCacheMib)
  }
}

/**
 * What to do for a program that needs the GPU while `profile` runs: nothing when there is room; else start the
 * profile again with only the changes that are needed (more VRAM left free, the light settings for RAM); else
 * pause, with the reason. `measured` is what the profile used at its last full start, when known.
 */
export function planHandoff(profile: Profile, measured: Measured | null, s: Snapshot): Plan {
  // A program that filled the VRAM may have spilled into shared memory: count all it holds as wanted too, so a
  // large one leads to a pause rather than to room that cannot be enough.
  const vramShort = Math.max(0, VRAM_HEADROOM_MIB - s.vramFreeMib) + (s.vramFreeMib < 512 ? s.programVramMib : 0)
  const ramShort = Math.max(0, RAM_HEADROOM_MIB - s.ramFreeMib)
  if (!vramShort && !ramShort) return { kind: 'none' }

  const changes: Partial<Profile> = {}
  const parts: string[] = []
  if (vramShort) {
    const extra = ceilGib(vramShort)
    if (extra > MAX_EXTRA_RESERVE_MIB) return { kind: 'pause', why: `it needs ${gib(extra)} more VRAM, more than Basalt can give and stay fast` }
    if (measured && measured.vramMib - extra < measured.vramMib * MIN_VRAM_SHARE) {
      return { kind: 'pause', why: `leaving ${gib(extra)} more VRAM free would make Basalt too slow` }
    }
    changes.vramReserveMib = (profile.vramReserveMib ?? 1024) + extra
    parts.push(`${gib(extra)} more VRAM left free`)
  }
  if (ramShort) {
    // A GB of margin on the estimate: guessing low here means paging, which slows the whole PC.
    if (!heavierThanLight(profile) || ramShort > LIGHT_RAM_SAVING_MIB - 1024) {
      return { kind: 'pause', why: `only ${gib(s.ramFreeMib)} of RAM is free, too little to keep the model loaded` }
    }
    Object.assign(changes, lighten(profile))
    parts.push(`lighter settings to save RAM (${LIGHT.maxRunning} requests at once, ${LIGHT.maxContext / 1024}k context, no images)`)
  }
  return { kind: 'adjust', changes, summary: parts.join(', ') }
}

/** Whether an adjusted profile is still short while the program runs: then it is paused after all. */
export function stillShort(s: Snapshot): string | null {
  if (s.ramFreeMib < 2048) return `RAM is still short (${gib(s.ramFreeMib)} free)`
  if (s.vramFreeMib < 256) return 'VRAM is still short'
  return null
}
