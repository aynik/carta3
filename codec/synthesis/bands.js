/** Carta3 Audio Codec - Four-band QMF synthesis filterbank. */

import {
  FRAME_SAMPLES,
  LAYERED_QMF_SYNTHESIS_CARRY_OFFSET,
  LAYERED_QMF_SYNTHESIS_CURSOR_OFFSET,
  LAYERED_QMF_SYNTHESIS_HISTORY_OFFSET,
  LAYERED_QMF_SYNTHESIS_LAST_TAP,
  LAYERED_QMF_SYNTHESIS_MIRROR_INDEX,
  QMF_SYNTHESIS_HISTORY_FLOATS,
} from '../core/constants.js'
import { SYNTHESIS_QMF_CURVE, SYNTHESIS_QMF_LEAD_TAP } from '../core/tables.js'

/**
 * Fold four interleaved decoded bands through the four-band synthesis QMF.
 *
 * @param {object} channel Decoder channel state containing synthesis history.
 * @returns {Float32Array} One reconstructed PCM frame view.
 * @nativeUnchecked Buffers have the fixed geometry owned by the channel state.
 */
export function synthesizeQmfChannel(channel) {
  const work = channel.synthesisBuffer
  const leadTap = SYNTHESIS_QMF_LEAD_TAP
  for (let frameOffset = 0; frameOffset < FRAME_SAMPLES; frameOffset += 4) {
    const base = frameOffset + QMF_SYNTHESIS_HISTORY_FLOATS
    const carry = frameOffset + LAYERED_QMF_SYNTHESIS_CARRY_OFFSET
    const s0 = work[base]
    const s1 = work[base + 1]
    const s2 = work[base + 2]
    const s3 = work[base + 3]

    let evenDifference = s0 - s1
    let evenSum = s0 + s1
    let oddSum = s3 + s2
    work[base] = Math.fround(evenDifference)
    evenDifference += work[carry] * leadTap
    let oddDifference = s3 - s2
    work[base + 3] = Math.fround(oddSum)
    work[base + 1] = Math.fround(evenSum)
    evenSum = evenSum * leadTap + work[carry + 1]
    oddSum = oddSum * leadTap + work[carry + 3]
    work[base + 2] = Math.fround(oddDifference)
    oddDifference += work[carry + 2] * leadTap

    let historyOffset = frameOffset + LAYERED_QMF_SYNTHESIS_CURSOR_OFFSET
    for (let tap = LAYERED_QMF_SYNTHESIS_LAST_TAP; tap >= 0; tap--) {
      const mirrored = LAYERED_QMF_SYNTHESIS_MIRROR_INDEX - tap
      const forwardTap = SYNTHESIS_QMF_CURVE[tap + 1]
      const mirroredTap = SYNTHESIS_QMF_CURVE[mirrored]
      const histBase = historyOffset + LAYERED_QMF_SYNTHESIS_HISTORY_OFFSET
      oddDifference += forwardTap * work[histBase + 2]
      evenDifference += forwardTap * work[histBase]
      evenSum += mirroredTap * work[histBase + 1]
      oddSum += mirroredTap * work[histBase + 3]
      if (tap !== 0) historyOffset -= 4
    }

    work[carry + 2] = Math.fround(evenSum - oddSum)
    let lane2 = evenSum - oddSum + work[frameOffset + 2] * leadTap
    work[carry + 1] = Math.fround(evenDifference + oddDifference)
    let lane1 =
      (evenDifference + oddDifference) * leadTap + work[frameOffset + 1]
    let lane0 = work[frameOffset] * leadTap + evenDifference - oddDifference
    work[carry] = Math.fround(evenDifference - oddDifference)
    let lane3 = (oddSum + evenSum) * leadTap + work[frameOffset + 3]
    work[carry + 3] = Math.fround(oddSum + evenSum)

    for (let tap = LAYERED_QMF_SYNTHESIS_LAST_TAP; tap >= 0; tap--) {
      const mirrored = LAYERED_QMF_SYNTHESIS_MIRROR_INDEX - tap
      const forwardTap = SYNTHESIS_QMF_CURVE[tap + 1]
      const mirroredTap = SYNTHESIS_QMF_CURVE[mirrored]
      const tapOffset = frameOffset + tap * 2
      lane2 += forwardTap * work[tapOffset + 4]
      lane0 += forwardTap * work[tapOffset + 2]
      lane1 += mirroredTap * work[tapOffset + 3]
      lane3 += mirroredTap * work[tapOffset + 5]
    }
    work[frameOffset] = Math.fround(lane0)
    work[frameOffset + 1] = Math.fround(lane1)
    work[frameOffset + 2] = Math.fround(lane2)
    work[frameOffset + 3] = Math.fround(lane3)
  }
  return work.subarray(0, FRAME_SAMPLES)
}
