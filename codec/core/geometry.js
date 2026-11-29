/** Shared ATRAC3 spectral and four-band work-image geometry. */

import { BAND_PART_FLOATS, BAND_STRIDE_FLOATS } from './constants.js'
import { QUANTIZATION_UNIT_OFFSETS } from './tables.js'

/**
 * Validate and return one residual band's coefficient range.
 *
 * @param {ArrayLike<number>} source Complete residual spectrum or symbol row.
 * @param {number} band Quantization-unit index.
 * @returns {object} Half-open coefficient range.
 */
export function residualBandRange(source, band) {
  if (!Number.isInteger(band) || band < 0 || band >= 32) {
    throw new RangeError('Invalid ATRAC3 residual band geometry')
  }
  const start = QUANTIZATION_UNIT_OFFSETS[band]
  const end = QUANTIZATION_UNIT_OFFSETS[band + 1]
  if (!source || source.length < end) {
    throw new RangeError('Invalid ATRAC3 residual band geometry')
  }
  return { start, end }
}

/**
 * Locate a subband's oldest gain-analysis half in the 132 kbps work image.
 *
 * @param {number} subband Subband index from zero through three.
 * @returns {number} Float offset in the analysis work image.
 */
export function bandGainOffset(subband) {
  return subband * BAND_STRIDE_FLOATS
}

/**
 * Locate a subband's middle MDCT half in the 132 kbps work image.
 *
 * @param {number} subband Subband index from zero through three.
 * @returns {number} Float offset in the analysis work image.
 */
export function bandMdctOffset(subband) {
  return bandGainOffset(subband) + BAND_PART_FLOATS
}

/**
 * Locate a subband's newest QMF half in the 132 kbps work image.
 *
 * @param {number} subband Subband index from zero through three.
 * @returns {number} Float offset in the analysis work image.
 */
export function bandSplitOffset(subband) {
  return bandGainOffset(subband) + 2 * BAND_PART_FLOATS
}
