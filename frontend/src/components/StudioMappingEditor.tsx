import { useId, useState } from 'react'
import { applyStudioMapping } from '../app/controller'
import { MAX_STUDIO_PARTS, STUDIO_KINDS, mappingProblem, nextAssignmentId, type StudioAssignment } from '../audio/live/studio'
import { STEM_LABELS } from '../audio/types'
import { useLiveStore } from '../state/liveStore'
import { ChannelMeters } from './ChannelMeters'

function inputName(ch: number, names: readonly string[] | null): string {
  const name = names?.[ch]
  return name ? `${ch + 1}: ${name}` : `Input ${ch + 1}`
}

/**
 * Says which input channel carries which instrument (Live Studio). The app
 * never guesses the instrument from the sound: the name and the kind come
 * from the user, or from the channel names the device itself reports.
 */
export function StudioMappingEditor({
  channels,
  provisional,
  channelNames,
  running,
}: {
  /** Channels the input has (or is expected to have before it starts). */
  channels: number
  provisional: boolean
  channelNames: readonly string[] | null
  /** A Studio input is running, so changes can be applied to it. */
  running: boolean
}) {
  const assignments = useLiveStore((s) => s.assignments)
  const setAssignments = useLiveStore((s) => s.setAssignments)
  const applied = useLiveStore((s) => s.appliedAssignments)
  const requesting = useLiveStore((s) => s.status === 'requesting')
  const [applyResult, setApplyResult] = useState<{ ok: boolean; text: string } | null>(null)
  const id = useId()
  const problem = mappingProblem(assignments, channels)
  const pending = running && JSON.stringify(applied) !== JSON.stringify(assignments)

  const update = (index: number, patch: Partial<StudioAssignment>) => {
    setApplyResult(null)
    setAssignments(assignments.map((a, i) => (i === index ? { ...a, ...patch } : a)))
  }
  const remove = (index: number) => {
    setApplyResult(null)
    setAssignments(assignments.filter((_, i) => i !== index))
  }
  const add = () => {
    setApplyResult(null)
    const used = new Set(assignments.flatMap((a) => (a.right === null ? [a.left] : [a.left, a.right])))
    let free = 0
    while (free < channels - 1 && used.has(free)) free++
    setAssignments([
      ...assignments,
      { id: nextAssignmentId(assignments), label: `Input ${free + 1}`, kind: 'other', left: free, right: null },
    ])
  }

  return (
    <fieldset disabled={requesting} className="mt-4 min-w-0 rounded-xl border border-white/10 p-3" data-testid="studio-mapping">
      <legend className="px-1 text-sm font-semibold text-white">Instruments and channels</legend>
      <p id={`${id}-hint`} className="text-xs leading-relaxed text-white/65">
        Say which input carries which instrument. The app does not guess instruments from the sound. Use two inputs for a
        stereo pair, such as keys or overhead microphones.{' '}
        {provisional
          ? 'These are starting choices. Start to detect the channels, then open Input settings to adjust them.'
          : `Mapping ${channels} input channel${channels === 1 ? '' : 's'}.`}
      </p>
      {running && (
        <div className="mt-2">
          <p className="mb-1 text-xs text-white/60">Input levels now</p>
          <ChannelMeters names={channelNames} />
        </div>
      )}
      <div className="relative mt-2 overflow-x-auto">
        <table className="w-full min-w-[30rem] text-left text-xs" aria-describedby={`${id}-hint`}>
          <thead className="text-white/60">
            <tr>
              <th scope="col" className="pb-1 font-normal">
                Name
              </th>
              <th scope="col" className="pb-1 font-normal">
                Shown as
              </th>
              <th scope="col" className="pb-1 font-normal">
                Input
              </th>
              <th scope="col" className="pb-1 font-normal">
                Stereo pair with
              </th>
              <th scope="col" className="pb-1 font-normal">
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {assignments.map((a, i) => {
              const n = i + 1
              return (
                <tr key={a.id} data-testid={`studio-row-${n}`}>
                  <td className="py-0.5 pr-2">
                    <input
                      type="text"
                      className="w-full rounded-md border border-white/15 bg-black/40 px-2 py-1 text-white"
                      value={a.label}
                      maxLength={40}
                      aria-label={`Instrument ${n} name`}
                      onChange={(e) => update(i, { label: e.target.value })}
                    />
                  </td>
                  <td className="py-0.5 pr-2">
                    <select
                      className="rounded-md border border-white/15 bg-black/40 px-1 py-1 text-white"
                      value={a.kind}
                      aria-label={`Instrument ${n} shown as`}
                      onChange={(e) => update(i, { kind: e.target.value as StudioAssignment['kind'] })}
                    >
                      {STUDIO_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {STEM_LABELS[k]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-0.5 pr-2">
                    <select
                      className="max-w-[10rem] rounded-md border border-white/15 bg-black/40 px-1 py-1 text-white"
                      value={a.left}
                      aria-label={`Instrument ${n} input`}
                      aria-describedby={`${id}-hint`}
                      onChange={(e) => update(i, { left: Number(e.target.value) })}
                    >
                      {Array.from({ length: channels }, (_, ch) => (
                        <option key={ch} value={ch}>
                          {inputName(ch, channelNames)}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-0.5 pr-2">
                    <select
                      className="max-w-[10rem] rounded-md border border-white/15 bg-black/40 px-1 py-1 text-white"
                      value={a.right ?? ''}
                      aria-label={`Instrument ${n} stereo pair with`}
                      aria-describedby={`${id}-hint`}
                      onChange={(e) => update(i, { right: e.target.value === '' ? null : Number(e.target.value) })}
                    >
                      <option value="">None (mono)</option>
                      {Array.from({ length: channels }, (_, ch) => ch)
                        .filter((ch) => ch !== a.left)
                        .map((ch) => (
                          <option key={ch} value={ch}>
                            {inputName(ch, channelNames)}
                          </option>
                        ))}
                    </select>
                  </td>
                  <td className="py-0.5">
                    <button
                      type="button"
                      className="btn px-2 py-1 text-xs"
                      onClick={() => remove(i)}
                      aria-label={`Remove instrument ${n}${a.label.trim() ? `, ${a.label.trim()}` : ''}`}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="btn px-2 py-1 text-xs" onClick={add} disabled={assignments.length >= MAX_STUDIO_PARTS}>
          Add instrument
        </button>
        {running && (
          <button
            type="button"
            className="btn btn-primary px-2 py-1 text-xs"
            disabled={!pending || problem !== null}
            onClick={() => {
              const failure = applyStudioMapping()
              setApplyResult(failure ? { ok: false, text: failure } : { ok: true, text: 'Mapping applied to the running input.' })
            }}
            data-testid="studio-apply"
          >
            Apply mapping
          </button>
        )}
        {running && pending && !problem && !applyResult && (
          <span className="text-xs text-amber-100/85">Changes are not applied yet.</span>
        )}
        {applyResult && (
          <span role="status" className={`text-xs ${applyResult.ok ? 'text-emerald-200' : 'text-amber-100'}`} data-testid="studio-apply-result">
            {applyResult.text}
          </span>
        )}
      </div>
      {problem && (
        <p role="alert" className="mt-2 text-xs text-amber-100" data-testid="studio-problem">
          {problem}
        </p>
      )}
    </fieldset>
  )
}
