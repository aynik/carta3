/**
 * Carta3 Audio Codec - Four-band QMF analysis cascades.
 *
 * Every encoder profile uses the same cascaded 48-tap analysis transform with
 * three independent delay lines.
 */

import {
  ANALYSIS_WORK_FLOATS,
  BAND_PART_FLOATS,
  FRAME_SAMPLES,
  HIGH_HISTORY_OFFSET,
  LAYERED_QMF_ANALYSIS_SCALE,
  LOW_HISTORY_OFFSET,
  QMF_ANALYSIS_DELAY_SAMPLES,
  QMF_ANALYSIS_HISTORY_FLOATS,
  QMF_HIGH_DELAY_OFFSET,
  QMF_LOW_DELAY_OFFSET,
  QMF_ROOT_DELAY_OFFSET,
  ROOT_HISTORY_OFFSET,
  SUBBAND_COUNT,
} from '../core/constants.js'
import { bandGainOffset, bandSplitOffset } from '../core/geometry.js'
import { analyzeQmf } from '../signal/qmf.js'

/**
 * Apply one reusable two-band QMF stage and publish its updated delay line.
 *
 * @param {Float32Array} input
 * @param {Float32Array} low
 * @param {Float32Array} high
 * @param {Float32Array} history
 * @param {object} scratch
 * @returns {void}
 */
function analyzeQmfPair(input, low, high, history, scratch) {
  const window = scratch.analysisWindows[input.length]
  if (!window) {
    throw new RangeError(
      `QMF analysis window for ${input.length} samples is required`
    )
  }
  window.set(history)
  window.set(input, history.length)
  scratch.outputBands[0] = low
  scratch.outputBands[1] = high
  analyzeQmf(window, scratch.outputBands)
  history.set(
    window.subarray(input.length, input.length + QMF_ANALYSIS_DELAY_SAMPLES)
  )
}

/**
 * Split one PCM frame through the common two-level four-band QMF cascade.
 *
 * @param {Float32Array} pcm One complete 1024-sample channel frame.
 * @param {Float32Array[]} bands Four caller-owned 256-sample band rows.
 * @param {Float32Array} rootHistory Root-stage delay line.
 * @param {Float32Array} lowHistory Low-branch delay line.
 * @param {Float32Array} highHistory High-branch delay line.
 * @param {object} scratch Operation-local QMF buffers.
 * @returns {void}
 */
function analyzeQmfCascade(
  pcm,
  bands,
  rootHistory,
  lowHistory,
  highHistory,
  scratch
) {
  analyzeQmfPair(pcm, scratch.firstLow, scratch.firstHigh, rootHistory, scratch)
  analyzeQmfPair(scratch.firstLow, bands[0], bands[1], lowHistory, scratch)
  analyzeQmfPair(scratch.firstHigh, bands[3], bands[2], highHistory, scratch)
}

/**
 * Advance one channel's three-deep history and analyze one PCM frame.
 *
 * @param {Float32Array} pcm One complete 1024-sample channel frame.
 * @param {Float32Array} analysisWork Frame-local 132 kbps analysis image.
 * @param {object} independentQmfScratch Operation-local QMF buffers.
 * @returns {Float32Array} `analysisWork` with its newest split slots populated.
 */
export function analyzeIndependentQmfChannel(
  pcm,
  analysisWork,
  independentQmfScratch
) {
  if (pcm.length < FRAME_SAMPLES) {
    throw new RangeError('ATRAC3 QMF analysis requires 1024 PCM samples')
  }
  if (analysisWork.length < ANALYSIS_WORK_FLOATS) {
    throw new RangeError('ATRAC3 QMF analysis work buffer is too short')
  }
  if (
    !independentQmfScratch ||
    independentQmfScratch.firstLow?.length < 512 ||
    independentQmfScratch.firstHigh?.length < 512 ||
    independentQmfScratch.analysisWindows?.[FRAME_SAMPLES]?.length <
      QMF_ANALYSIS_DELAY_SAMPLES + FRAME_SAMPLES ||
    independentQmfScratch.analysisWindows?.[FRAME_SAMPLES / 2]?.length <
      QMF_ANALYSIS_DELAY_SAMPLES + FRAME_SAMPLES / 2
  ) {
    throw new RangeError('ATRAC3 QMF scratch has invalid geometry')
  }

  for (let band = 0; band < SUBBAND_COUNT; band++) {
    const base = bandGainOffset(band)
    analysisWork.copyWithin(
      base,
      base + BAND_PART_FLOATS,
      base + 3 * BAND_PART_FLOATS
    )
  }

  const rootHistory = analysisWork.subarray(
    ROOT_HISTORY_OFFSET,
    ROOT_HISTORY_OFFSET + QMF_ANALYSIS_DELAY_SAMPLES
  )
  const bands = independentQmfScratch.cascadeOutputs
  bands[0] = analysisWork.subarray(
    bandSplitOffset(0),
    bandSplitOffset(0) + BAND_PART_FLOATS
  )
  bands[1] = analysisWork.subarray(
    bandSplitOffset(1),
    bandSplitOffset(1) + BAND_PART_FLOATS
  )
  bands[2] = analysisWork.subarray(
    bandSplitOffset(2),
    bandSplitOffset(2) + BAND_PART_FLOATS
  )
  bands[3] = analysisWork.subarray(
    bandSplitOffset(3),
    bandSplitOffset(3) + BAND_PART_FLOATS
  )
  analyzeQmfCascade(
    pcm,
    bands,
    rootHistory,
    analysisWork.subarray(
      LOW_HISTORY_OFFSET,
      LOW_HISTORY_OFFSET + QMF_ANALYSIS_DELAY_SAMPLES
    ),
    analysisWork.subarray(
      HIGH_HISTORY_OFFSET,
      HIGH_HISTORY_OFFSET + QMF_ANALYSIS_DELAY_SAMPLES
    ),
    independentQmfScratch
  )

  return analysisWork
}

/**
 * Analyze one low-rate channel through the common four-band QMF cascade.
 *
 * @param {Float32Array} pcm One complete PCM frame.
 * @param {Float32Array} spectrum Destination for four interleaved bands.
 * @param {Float32Array} history Three consecutive 46-sample delay lines.
 * @param {object} qmfScratch Operation-local QMF buffers.
 * @returns {Float32Array} `spectrum` after analysis.
 */
export function analyzeLayeredQmfChannel(pcm, spectrum, history, qmfScratch) {
  if (
    pcm.length < FRAME_SAMPLES ||
    spectrum.length < FRAME_SAMPLES ||
    history.length < QMF_ANALYSIS_HISTORY_FLOATS ||
    !qmfScratch ||
    qmfScratch.layeredBands?.length < SUBBAND_COUNT
  ) {
    throw new RangeError('ATRAC3 layered QMF has invalid buffer geometry')
  }
  const bands = qmfScratch.layeredBands
  analyzeQmfCascade(
    pcm,
    bands,
    history.subarray(
      QMF_ROOT_DELAY_OFFSET,
      QMF_ROOT_DELAY_OFFSET + QMF_ANALYSIS_DELAY_SAMPLES
    ),
    history.subarray(
      QMF_LOW_DELAY_OFFSET,
      QMF_LOW_DELAY_OFFSET + QMF_ANALYSIS_DELAY_SAMPLES
    ),
    history.subarray(
      QMF_HIGH_DELAY_OFFSET,
      QMF_HIGH_DELAY_OFFSET + QMF_ANALYSIS_DELAY_SAMPLES
    ),
    qmfScratch
  )
  for (let sample = 0; sample < BAND_PART_FLOATS; sample++) {
    const destination = sample * SUBBAND_COUNT
    for (let band = 0; band < SUBBAND_COUNT; band++) {
      spectrum[destination + band] =
        bands[band][sample] * LAYERED_QMF_ANALYSIS_SCALE
    }
  }
  return spectrum
}
