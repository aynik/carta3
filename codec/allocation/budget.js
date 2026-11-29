/**
 * Carta3 Audio Codec - Shared-budget selection for 66 kbps joint stereo.
 *
 * Detached candidates are allocated and destination-free priced over a bounded
 * split frontier. Frame offsets and byte publication remain pipeline concerns.
 */

import { measureResidualBand } from './residual.js'
import { QUANTIZATION_UNIT_OFFSETS } from '../core/tables.js'
import { allocateLayeredResidual } from './layered.js'
import { buildMaskFromBandMeasures } from './distortion.js'
import { measureResidualBandMeasures } from './refine.js'
import { measureResidualSource } from './source.js'
import { MIN_SHIFT, SPLIT_EXPLORE_SPAN } from '../core/constants.js'
import { BUDGET_SHIFT_DELTAS } from '../core/tables.js'
import { absoluteMaximum } from '../utils.js'

/**
 * Build one masking curve from precomputed per-layer band measures.
 *
 * @param {object[][]} sourceBands Per-layer 32-band source measurements.
 * @returns {Float64Array}
 */
function mergedSourceMask(sourceBands) {
  const merged = Array.from({ length: 32 }, (_, band) => ({
    energy: sourceBands[0][band].energy + sourceBands[1][band].energy,
    peak: Math.max(sourceBands[0][band].peak, sourceBands[1][band].peak),
    width: Math.max(sourceBands[0][band].width, sourceBands[1][band].width),
  }))
  return buildMaskFromBandMeasures(merged)
}

/**
 * Measure per-band error for one detached allocation work.
 *
 * @param {object} layer
 * @param {object} allocation
 * @returns {Float64Array}
 */
function reconstructionNoise(layer, allocation) {
  /** @type {i32} */
  const activeBands = Math.max(0, Math.min(32, allocation.activeBandCount))
  /** @type {Float32Array} */
  const spectrum = layer.spectrum
  const noise = new Float64Array(32)
  for (let band = 0; band < noise.length; band++) {
    const mode = band < activeBands ? allocation.modes[band] : 0
    const scaleFactor = band < activeBands ? allocation.scaleFactors[band] : 0
    /** @type {number} */
    const error = measureResidualBand(spectrum, band, mode, scaleFactor).error
    noise[band] = error
  }
  return noise
}

/**
 * Sum both layer errors after normalization by the shared masking curve.
 *
 * @param {Float64Array} mask
 * @param {Float64Array} primaryNoise
 * @param {Float64Array} secondaryNoise
 * @returns {number}
 */
function maskedDistortion(mask, primaryNoise, secondaryNoise) {
  let distortion = 0
  for (let band = 0; band < 32; band++) {
    distortion += (primaryNoise[band] + secondaryNoise[band]) / mask[band]
  }
  return distortion
}

/**
 * Expand configured split deltas into a de-duplicated bounded frontier.
 *
 * @param {number} seed
 * @returns {number[]}
 */
function uniqueShiftFrontier(seed) {
  const frontier = []
  for (const delta of BUDGET_SHIFT_DELTAS) {
    const candidate = Math.max(MIN_SHIFT, seed + delta)
    if (!frontier.includes(candidate)) frontier.push(candidate)
  }
  return frontier
}

/**
 * Compute the energy-dependent primary joint-layer seed budget.
 *
 * @param {object[]} layers Two transformed layered-channel states.
 * @param {number} bytesPerLayer Nominal half-frame byte span.
 * @param {object} jointStereo Selected joint-stereo hints and history.
 * @param {number} candidateBandLimit Shared active-band ceiling.
 * @returns {number} Seed bit budget for the primary layer.
 */
export function jointPrimaryBitBudget(
  layers,
  bytesPerLayer,
  jointStereo,
  candidateBandLimit
) {
  let primaryBand =
    Math.min(layers[0].scaleFactorBandLimit, candidateBandLimit) - 1
  primaryBand = Math.min(primaryBand, 0x12)
  let primaryEnergy = 0
  for (let band = primaryBand; band >= 0; band--) {
    const start = QUANTIZATION_UNIT_OFFSETS[band]
    const end = QUANTIZATION_UNIT_OFFSETS[band + 1]
    primaryEnergy +=
      absoluteMaximum(layers[0].spectrum, start, end) * (end - start)
  }

  let secondaryEnergy = 0
  const secondaryBandLimit = Math.min(
    layers[1].scaleFactorBandLimit,
    candidateBandLimit
  )
  for (let band = 0; band < secondaryBandLimit; band++) {
    const start = QUANTIZATION_UNIT_OFFSETS[band]
    const end = QUANTIZATION_UNIT_OFFSETS[band + 1]
    secondaryEnergy +=
      absoluteMaximum(layers[1].spectrum, start, end) * (end - start)
  }

  const primaryDefault = layers[0].bitBudget | 0
  const targetBudget = (bytesPerLayer << 4) - 0x3b
  const mode = jointStereo.absoluteModeHints[0]
  let scaledSecondaryEnergy = secondaryEnergy + secondaryEnergy
  if (mode !== 3) scaledSecondaryEnergy += scaledSecondaryEnergy
  if (
    Number.isNaN(scaledSecondaryEnergy) ||
    scaledSecondaryEnergy < 1 ||
    (mode !== 3 && scaledSecondaryEnergy < 4)
  ) {
    return targetBudget
  }
  const interpolation = Math.max(
    0,
    Math.min(1, (primaryEnergy / scaledSecondaryEnergy - 3) / 9)
  )
  const shift = Math.trunc((targetBudget - primaryDefault) * interpolation)
  return primaryDefault + (shift & ~7)
}

/**
 * Probe the bounded shared-budget frontier and retain only the best detached
 * allocation pair. Candidate emission is exact pricing, not frame publication.
 *
 * @param {object} input Detached layer state and reusable allocation storage.
 * @param {object[]} input.layers Two transformed layer states.
 * @param {object[]} input.outputWorks Selected allocation destinations.
 * @param {object[]} input.candidateWorks Reusable candidate allocation works.
 * @param {object[]} input.residualSourceProfiles Reusable analysis profiles.
 * @param {object} input.jointStereo Selected joint-stereo history and hints.
 * @param {number} input.bytesPerFrame Complete shared frame size.
 * @param {Function} input.measureLayerBits
 * Exact syntax counter supplied by the pipeline's I/O boundary.
 * @param {object[][]} [input.sourceBands] Optional precomputed per-layer band measures.
 * @returns {number} Selected byte split between the two allocation works.
 */
export function allocateJointLayers({
  layers,
  outputWorks,
  candidateWorks,
  residualSourceProfiles,
  jointStereo,
  bytesPerFrame,
  measureLayerBits,
  sourceBands = [
    measureResidualBandMeasures(layers[0].spectrum),
    measureResidualBandMeasures(layers[1].spectrum),
  ],
}) {
  const bytesPerLayer = bytesPerFrame / 2
  const frameBytes = bytesPerLayer * 2
  const frameBits = frameBytes * 8
  const bandLimit = Math.max(
    layers[0].scaleFactorBandLimit,
    layers[1].scaleFactorBandLimit
  )
  const seed = jointPrimaryBitBudget(
    layers,
    bytesPerLayer,
    jointStereo,
    bandLimit
  )
  const profiles = layers.map((layer, index) =>
    measureResidualSource(layer, residualSourceProfiles[index])
  )
  const mask = mergedSourceMask(sourceBands)
  const stereoMode = jointStereo.previousOutputSelector
  let selected = null

  for (const primaryBudget of uniqueShiftFrontier(seed)) {
    if (selected && primaryBudget < seed - SPLIT_EXPLORE_SPAN) break
    candidateWorks[0].reset()
    allocateLayeredResidual(
      layers[0],
      profiles[0],
      Math.min(layers[0].scaleFactorBandLimit, bandLimit),
      primaryBudget,
      stereoMode,
      candidateWorks[0]
    )
    const primaryBits = measureLayerBits(layers[0], candidateWorks[0], {
      previousOutput: stereoMode,
      gainSelectors: jointStereo.absoluteModeHints,
    })
    const split = Math.ceil(primaryBits / 8)
    if (split >= frameBytes) continue

    const secondaryBudget = Math.max(MIN_SHIFT, (frameBytes - split) * 8 - 0x1b)
    candidateWorks[1].reset()
    allocateLayeredResidual(
      layers[1],
      profiles[1],
      Math.min(layers[1].scaleFactorBandLimit, bandLimit),
      secondaryBudget,
      stereoMode,
      candidateWorks[1]
    )
    const secondaryBits = measureLayerBits(layers[1], candidateWorks[1], {
      previousOutput: stereoMode,
      gainSelectors: jointStereo.absoluteModeHints,
    })
    const secondaryEnd = split * 8 + secondaryBits
    if (secondaryEnd > frameBits) continue

    const distortion = maskedDistortion(
      mask,
      reconstructionNoise(layers[0], candidateWorks[0]),
      reconstructionNoise(layers[1], candidateWorks[1])
    )
    if (!selected || distortion < selected.distortion) {
      outputWorks[0].copyFrom(candidateWorks[0])
      outputWorks[1].copyFrom(candidateWorks[1])
      selected = { split, distortion }
    }
  }

  if (!selected) {
    throw new RangeError('No feasible ATRAC3 joint-stereo layer split')
  }
  return selected.split
}
