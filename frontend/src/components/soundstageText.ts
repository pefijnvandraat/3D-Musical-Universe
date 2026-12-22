import type { SoundstageFeatures } from '../audio/analysis/soundstage'
import { MIXTURE_KINDS } from '../audio/analysis/soundstage'
import { formatHz } from '../scenes/soundstage/stageLayout'
import { isAudible, type StemUiState } from '../state/stemsStore'

/** Plain-language descriptions of Soundstage measurements, shared by the legend, the table and the scene labels. */

export function describePan(pan: number): string {
  const p = Math.round(Math.abs(pan) * 100)
  if (p < 8) return 'Centre'
  return `${pan < 0 ? 'Left' : 'Right'} ${p}%`
}

export function describeWidth(width: number): string {
  const p = Math.round(width * 100)
  if (width < 0.1) return `narrow (${p}%)`
  if (width < 0.4) return `medium width (${p}%)`
  return `wide (${p}%)`
}

/** A table cell as a short main value with an optional second line. */
export interface CellText {
  main: string
  detail: string
}

export function describeRange(f: SoundstageFeatures): CellText {
  if (f.lowHz <= 0 || f.highHz <= 0) return { main: 'No sound yet', detail: '' }
  return { main: formatHz(f.lowHz), detail: `to ${formatHz(f.highHz)}` }
}

export function depthZone(depth: number): 'Front' | 'Middle' | 'Back' {
  return depth < 0.34 ? 'Front' : depth < 0.67 ? 'Middle' : 'Back'
}

export function describeDepth(f: SoundstageFeatures): CellText {
  if (f.depthConfidence === 'none') return { main: 'No estimate', detail: '' }
  return { main: `${depthZone(f.depth)} ${Math.round(f.depth * 100)}%`, detail: `${f.depthConfidence} confidence` }
}

/**
 * Short reasons why a measurement is limited, in the order a listener would ask about them. `live` words them for a
 * live input; `studio` means each part is one channel the user named, so "Other" is not a mixture of instruments.
 */
export function evidenceNotes(f: SoundstageFeatures, live = false, studio = false): string[] {
  const notes: string[] = []
  if (f.evidence === 'mono-file')
    notes.push(
      live
        ? 'Mono input: no left/right information, so it sits in the centre. Depth can only use fades. A stereo audio interface or desk output shows left and right.'
        : 'Mono file: no left/right information, so it sits in the centre. Depth can only use fades.',
    )
  if (f.evidence === 'identical')
    notes.push('Left and right are identical: exact centre. Width and stereo depth cues cannot be measured.')
  if (f.kind === 'other' && !studio) notes.push('Mixture of several instruments: its placement is an average.')
  if (f.kind === 'mix')
    notes.push(
      live
        ? 'Whole live input, not separated: its placement is an average of everything the input picks up.'
        : 'Whole song, not separated: its placement is an average of all instruments.',
    )
  if (f.phaseWarning) notes.push('Left and right partly cancel each other (opposite phase).')
  if (f.evidence === 'waiting')
    notes.push(live ? 'Not heard yet: no sound has reached the input.' : 'Not heard yet: play the song to collect evidence.')
  else if (f.depthConfidence === 'none') notes.push('Not enough stereo or fade evidence for a depth estimate yet.')
  else if (f.depthConfidence === 'low' && !MIXTURE_KINDS.has(f.kind))
    notes.push('Depth rests on one cue only: treat it as a rough hint.')
  return notes
}

export type StageAudibility = 'Hidden' | 'Muted' | 'Silent' | 'Audible'

/** What the listener hears from a stem right now: hidden picture, muted, not playing at this moment, or audible. */
export function stageAudibility(stem: StemUiState, all: StemUiState[], level: number): StageAudibility {
  if (!stem.visible) return 'Hidden'
  if (!isAudible(stem, all)) return 'Muted'
  return level < 0.04 ? 'Silent' : 'Audible'
}

export const DEPTH_CAVEAT =
  'Depth is an estimate from how much left and right differ, how reverb builds up after notes start, and how fast sounds fade. Wide recordings or long natural decays can look further back. A finished stereo file does not reveal the original reverb or dry/wet settings.'

export const DEPTH_CAVEAT_LIVE =
  'Depth is an estimate from how much left and right differ, how reverb builds up after notes start, and how fast sounds fade. With live input, the room and the microphone placement shape these cues, so it does not reveal reverb or dry/wet settings on the desk.'
