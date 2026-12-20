export const SUPPORTED_EXTENSIONS = [
  'mp3',
  'wav',
  'flac',
  'ogg',
  'oga',
  'opus',
  'm4a',
  'aac',
  'aif',
  'aiff',
  'webm',
  'wma',
] as const

export const MAX_FILE_MB = 200

export const ACCEPT_ATTRIBUTE = [...SUPPORTED_EXTENSIONS.map((e) => `.${e}`), 'audio/*'].join(',')

export type ValidationResult = { ok: true } | { ok: false; message: string }

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : ''
}

const FRIENDLY_FORMATS = 'MP3, WAV, FLAC, OGG, OPUS, M4A, AAC or AIFF'

/** Client-side checks before a file is uploaded or decoded. */
export function validateAudioFile(file: { name: string; size: number; type: string }): ValidationResult {
  if (file.size === 0) {
    return { ok: false, message: `"${file.name}" is empty. Please choose a music file that contains audio.` }
  }
  const ext = fileExtension(file.name)
  const knownExtension = (SUPPORTED_EXTENSIONS as readonly string[]).includes(ext)
  const audioMime = file.type.startsWith('audio/')
  if (!knownExtension && !audioMime) {
    const kind = ext ? `.${ext} files are` : 'This file is'
    return {
      ok: false,
      message: `${kind} not supported. Please choose an audio file such as ${FRIENDLY_FORMATS}.`,
    }
  }
  if (file.size > MAX_FILE_MB * 1024 * 1024) {
    const mb = Math.round(file.size / (1024 * 1024))
    return {
      ok: false,
      message: `"${file.name}" is ${mb} MB. The maximum size is ${MAX_FILE_MB} MB.`,
    }
  }
  return { ok: true }
}

/** Human-friendly title from a file name ("01 - My Song.mp3" -> "01 - My Song"). */
export function titleFromFileName(name: string): string {
  const dot = name.lastIndexOf('.')
  const base = dot > 0 ? name.slice(0, dot) : name
  return base.replace(/[_]+/g, ' ').trim() || 'Untitled track'
}
