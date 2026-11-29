/** ATRAC3 inverse-transform lapping and synthesis publication. */

import {
  DECODER_MAX_UNITS,
  DECODER_SPECTRAL_LINES_PER_UNIT,
  DECODER_SPECTRUM_FLOATS_PER_UNIT,
  FRAME_SAMPLES,
  HALF_FRAME_SAMPLES,
  RESIDUAL_DELAY_SAMPLES,
  SUBBAND_COUNT,
} from '../core/constants.js'
import {
  INVERSE_TRANSFORM_COEFFICIENTS,
  INVERSE_TRANSFORM_SCALES,
  TRANSFORM_REORDER_INDICES,
} from '../core/tables.js'
import { inverseMdct256 } from '../signal/mdct.js'
import { float32Subtract } from '../utils.js'

/**
 * Inverse-transform one spectral unit and update its overlap history.
 *
 * @param {Float32Array} spectrum Mutable reconstructed spectrum.
 * @param {number} blockIndex Interleaved subband index.
 * @param {number} gainIndex Initial transform scale selector.
 * @param {object} synthesis Transaction-staged decoder channel state.
 * @nativeUnchecked Buffers are validated before the fixed 128-row synthesis loop.
 */
export function inverseMdctBlock(spectrum, blockIndex, gainIndex, synthesis) {
  if (
    spectrum.length !== DECODER_SPECTRAL_LINES_PER_UNIT ||
    blockIndex < 0 ||
    blockIndex >= DECODER_MAX_UNITS
  ) {
    throw new RangeError('Invalid ATRAC3 inverse block geometry')
  }

  if ((blockIndex & 1) === 0) {
    for (let lower = 0; lower < DECODER_SPECTRUM_FLOATS_PER_UNIT; lower++) {
      spectrum[lower] = float32Subtract(
        spectrum[lower],
        spectrum[DECODER_SPECTRAL_LINES_PER_UNIT - 1 - lower]
      )
    }
  } else {
    for (let lower = 0; lower < DECODER_SPECTRUM_FLOATS_PER_UNIT; lower++) {
      const mirror = DECODER_SPECTRAL_LINES_PER_UNIT - 1 - lower
      const lowerValue = spectrum[lower]
      spectrum[lower] = float32Subtract(spectrum[mirror], lowerValue)
      spectrum[mirror] = lowerValue
    }
  }

  inverseMdct256(spectrum)

  const synthesisBase = RESIDUAL_DELAY_SAMPLES + blockIndex
  const gain = INVERSE_TRANSFORM_SCALES[gainIndex]
  const overlap = synthesis.overlap[blockIndex]
  const synthesisBuffer = synthesis.synthesisBuffer
  for (
    let tableIndex = 0;
    tableIndex < DECODER_SPECTRUM_FLOATS_PER_UNIT;
    tableIndex++
  ) {
    const reorder = TRANSFORM_REORDER_INDICES[tableIndex]
    const coeffBase = reorder * SUBBAND_COUNT
    const c0 = INVERSE_TRANSFORM_COEFFICIENTS[coeffBase]
    const c1 = INVERSE_TRANSFORM_COEFFICIENTS[coeffBase + 1]
    const c2 = INVERSE_TRANSFORM_COEFFICIENTS[coeffBase + 2]
    const c3 = INVERSE_TRANSFORM_COEFFICIENTS[coeffBase + 3]
    const source = tableIndex * 2
    const first = spectrum[source]
    const second = spectrum[source + 1]
    const difference = first - second
    const scaledSum = c3 * second
    const previous = overlap[reorder]
    const rotatedDifference = (difference - scaledSum) * gain * c2
    const lowerOutput =
      synthesisBase +
      (DECODER_SPECTRUM_FLOATS_PER_UNIT - 1 - reorder) * SUBBAND_COUNT
    const upperOutput =
      synthesisBase + reorder * SUBBAND_COUNT + HALF_FRAME_SAMPLES
    synthesisBuffer[lowerOutput] = Math.fround(
      previous - c0 * rotatedDifference
    )
    synthesisBuffer[upperOutput] = Math.fround(
      c0 * previous + rotatedDifference
    )
    overlap[reorder] = Math.fround((difference + scaledSum) * c1)
  }
}

/**
 * Synthesize all active transform units for one channel and zero inactive tails.
 *
 * @param {object} channel Staged decoder channel state.
 * @param {object} decoded Parsed channel syntax for the current frame.
 * @param {Float32Array} channelSpectrum Reconstructed 1024-line spectrum.
 * @returns {number} Active transform-unit count for gain synthesis.
 */
export function synthesizeChannelSpectrum(channel, decoded, channelSpectrum) {
  const currentBlockCount = decoded.coefficientBlocks
  const blockCount = Math.max(currentBlockCount, channel.previousBlockCount)
  channel.previousBlockCount = currentBlockCount
  channel.synthesisBuffer.copyWithin(
    0,
    FRAME_SAMPLES,
    FRAME_SAMPLES + RESIDUAL_DELAY_SAMPLES
  )
  const activeBlocks = Math.min(blockCount, DECODER_MAX_UNITS)
  for (let unit = 0; unit < activeBlocks; unit++) {
    const spectrumOffset = unit * DECODER_SPECTRAL_LINES_PER_UNIT
    const spectrum = channelSpectrum.subarray(
      spectrumOffset,
      spectrumOffset + DECODER_SPECTRAL_LINES_PER_UNIT
    )
    inverseMdctBlock(spectrum, unit, decoded.pairTables[unit].gains[0], channel)
  }
  for (let unit = activeBlocks; unit < DECODER_MAX_UNITS; unit++) {
    channel.overlap[unit].fill(0)
    for (
      let sample = unit;
      sample < FRAME_SAMPLES;
      sample += DECODER_MAX_UNITS
    ) {
      channel.synthesisBuffer[RESIDUAL_DELAY_SAMPLES + sample] = 0
    }
  }
  return activeBlocks
}
