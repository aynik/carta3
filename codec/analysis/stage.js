/**
 * Carta3 signal-analysis stage.
 *
 * Stable profile selection chooses one flat analysis recipe at construction.
 */

import {
  analyzeIndependentQmfChannel,
  analyzeLayeredQmfChannel,
} from './bands.js'
import { planGainRecords } from './gain/independent.js'
import { analyzeLayeredGain } from './gain/layered.js'
import {
  writeIndependentMdctOutputs,
  writeLayeredMdctOutputs,
} from './spectrum.js'
import { selectJointStereoModes, selectJointStereoRatios } from './stereo.js'
import {
  BAND_PART_FLOATS,
  FORWARD_TRANSFORM_CARRY_OFFSET,
  FRAME_SAMPLES,
  GAIN_SCALE_SAMPLES,
  SUBBAND_COUNT,
  TRANSFORM_CARRY_OFFSET_FLOATS,
} from '../core/constants.js'
import { bandMdctOffset } from '../core/geometry.js'
import { selectEncoderMode } from '../core/profiles.js'
import {
  applyLayeredGainScale,
  prepareGainAdjustedWindows,
} from '../signal/gain.js'
import { applyJointStereoConversion } from '../signal/stereo.js'
import { pipe } from '../utils.js'

/** Identify a failed pre-transform sound-unit phase and channel. */
class SoundUnitAnalysisError extends Error {
  /**
   * Create an error annotated with its failed phase and channel index.
   *
   * @param {string} stage
   * @param {number} channel
   */
  constructor(stage, channel) {
    super(`ATRAC3 ${stage} failed for channel ${channel}`)
    this.name = 'SoundUnitAnalysisError'
    this.stage = stage
    this.channel = channel
  }
}

/**
 * Expose the four newest QMF halves without copying them.
 *
 * @param {Float32Array} analysisWork
 * @returns {Float32Array[]}
 */
function currentBandHalves(analysisWork) {
  return Array.from({ length: SUBBAND_COUNT }, (_, band) => {
    const offset = bandMdctOffset(band)
    return analysisWork.subarray(offset, offset + BAND_PART_FLOATS)
  })
}

/**
 * Expose the coded-gain MDCT overlap carry.
 *
 * @param {Float32Array} analysisWork
 * @returns {Float32Array}
 */
function transformCarry(analysisWork) {
  return analysisWork.subarray(
    TRANSFORM_CARRY_OFFSET_FLOATS,
    TRANSFORM_CARRY_OFFSET_FLOATS + FRAME_SAMPLES
  )
}

/**
 * Expose the independent zero-gain reference overlap carry.
 *
 * @param {Float32Array} analysisWork
 * @returns {Float32Array}
 */
function referenceTransformCarry(analysisWork) {
  return analysisWork.subarray(
    FORWARD_TRANSFORM_CARRY_OFFSET,
    FORWARD_TRANSFORM_CARRY_OFFSET + FRAME_SAMPLES
  )
}

/**
 * Advance the four-band QMF histories for both frame-transaction channels.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Independent band analysis.
 */
export function analyzeBands(context) {
  const encoder = context.bufferPool.encoder
  return (frame) => {
    for (let channel = 0; channel < frame.channels.length; channel++) {
      analyzeIndependentQmfChannel(
        frame.channels[channel],
        frame.analysisWork[channel],
        encoder.scratch.qmf
      )
    }
    frame.bandHalves =
      frame.analysisWork === encoder.frame.analysisWork
        ? encoder.frame.bandHalves
        : frame.analysisWork.map(currentBandHalves)
    return frame
  }
}

/**
 * Plan both channels' gain records before either plan can be published.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Independent gain analysis.
 */
export function planGain(context) {
  const encoder = context.bufferPool.encoder
  return (frame) => {
    for (let channel = 0; channel < frame.channels.length; channel++) {
      const planned = planGainRecords(
        frame.analysisWork[channel],
        frame.previousGainRecords[channel],
        frame.channelBlocks[channel].gainRecords,
        encoder.scratch.gainScale,
        encoder.scratch.gainAnalysis
      )
      if (!planned) {
        throw new SoundUnitAnalysisError('gain planning', channel)
      }
    }
    return frame
  }
}

/**
 * Apply selected gain windows and advance carry without transforming.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Gain-window application.
 */
export function prepareGainWindows(context) {
  const encoder = context.bufferPool.encoder
  return (frame) => {
    for (let channel = 0; channel < 2; channel++) {
      const prepared = prepareGainAdjustedWindows(
        frame.bandHalves[channel],
        frame.previousGainRecords[channel],
        frame.channelBlocks[channel].gainRecords,
        transformCarry(frame.analysisWork[channel]),
        encoder.frame.preparedMdctWindows[channel],
        encoder.scratch.gainScale
      )
      if (!prepared) {
        throw new SoundUnitAnalysisError('gain application', channel)
      }
    }
    frame.mdctWindows = encoder.frame.preparedMdctWindows
    return frame
  }
}

/**
 * Transform prepared four-band windows without applying or selecting gain.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Coded-spectrum operation.
 */
export function transformSpectrum(context) {
  const encoder = context.bufferPool.encoder
  return (frame) => {
    for (let channel = 0; channel < 2; channel++) {
      writeIndependentMdctOutputs(
        frame.mdctWindows[channel],
        encoder.frame.analyzedSpectra[channel],
        encoder.scratch.mdct[channel]
      )
    }
    frame.spectra = encoder.frame.analyzedSpectra
    return frame
  }
}

/**
 * Prepare the independent zero-gain comparison used by allocation, skipping
 * redundant MDCTs on subbands with no active current or prior gain points.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Reference-window application.
 */
export function prepareReference(context) {
  const encoder = context.bufferPool.encoder
  return (frame) => {
    encoder.frame.referenceTransformNeeded.fill(0)
    frame.referenceTransformNeeded = encoder.frame.referenceTransformNeeded
    for (let channel = 0; channel < 2; channel++) {
      const currentRecords = frame.channelBlocks[channel].gainRecords
      const previousRecords = frame.previousGainRecords[channel]
      const carry = referenceTransformCarry(frame.analysisWork[channel])
      const bands = frame.bandHalves[channel]
      const referenceWindows = encoder.frame.preparedReferenceWindows[channel]
      const referenceSpectrum = encoder.frame.referenceSpectra[channel]
      const analyzedSpectrum = frame.spectra[channel]
      let bandMask = 0

      for (let band = 0; band < SUBBAND_COUNT; band++) {
        const carryOffset = band * BAND_PART_FLOATS
        const currentHalf = bands[band]
        if (
          currentRecords[band].entries === 0 &&
          previousRecords[band].entries === 0
        ) {
          referenceSpectrum.set(
            analyzedSpectrum.subarray(
              carryOffset,
              carryOffset + BAND_PART_FLOATS
            ),
            carryOffset
          )
          carry.set(currentHalf, carryOffset)
          continue
        }
        const windowOffset = band * GAIN_SCALE_SAMPLES
        referenceWindows.set(
          carry.subarray(carryOffset, carryOffset + BAND_PART_FLOATS),
          windowOffset
        )
        referenceWindows.set(currentHalf, windowOffset + BAND_PART_FLOATS)
        carry.set(currentHalf, carryOffset)
        bandMask |= 1 << band
      }
      frame.referenceTransformNeeded[channel] = bandMask
    }
    frame.referenceWindows = encoder.frame.preparedReferenceWindows
    frame.referenceSpectra = encoder.frame.referenceSpectra
    return frame
  }
}

/**
 * Transform only zero-gain subband windows that require a second MDCT.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Reference MDCT operation.
 */
export function transformReference(context) {
  const encoder = context.bufferPool.encoder
  return (frame) => {
    for (let channel = 0; channel < 2; channel++) {
      const bandMask = frame.referenceTransformNeeded[channel]
      if (bandMask === 0) continue
      writeIndependentMdctOutputs(
        frame.referenceWindows[channel],
        frame.referenceSpectra[channel],
        encoder.scratch.mdct[channel],
        bandMask
      )
    }
    return frame
  }
}

/**
 * Run the stateful low-rate QMF over the complete stereo transaction.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Layered band analysis.
 */
export function analyzeLayeredBands(context) {
  const encoder = context.bufferPool.encoder
  return (frame) => {
    for (let layer = 0; layer < 2; layer++) {
      const state = frame.layers[layer]
      analyzeLayeredQmfChannel(
        frame.channels[layer],
        state.spectrum,
        state.qmfHistory,
        encoder.scratch.qmf
      )
    }
    return frame
  }
}

/**
 * Select 66 kbps modes and ratios without modifying either spectrum.
 *
 * @returns {Function} Stereo selection operation.
 */
export function selectStereo() {
  return (frame) => {
    const energies = selectJointStereoModes(frame.jointStereo, frame.layers)
    selectJointStereoRatios(frame.jointStereo, energies)
    return frame
  }
}

/**
 * Apply the fully selected 66 kbps conversion to both spectra.
 *
 * @returns {Function} Stereo mapping operation.
 */
export function applyStereo() {
  return (frame) => {
    applyJointStereoConversion(frame.jointStereo, frame.layers)
    return frame
  }
}

/**
 * Select layered gain regions without modifying transform samples.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Layered gain analysis.
 */
export function planLayeredGain(context) {
  const encoder = context.bufferPool.encoder
  const words = encoder.frame.layerWords
  const scratch = encoder.scratch.layeredGain
  return (frame) => {
    const hints = frame.jointStereo.absoluteModeHints
    const modes = frame.jointStereo.slotModes
    for (let layer = 0; layer < 2; layer++) {
      analyzeLayeredGain(
        frame.layers[layer],
        hints,
        modes,
        words[layer],
        scratch
      )
    }
    frame.layerWords = words
    return frame
  }
}

/**
 * Apply each layered gain plan to its detached transform input.
 *
 * @returns {Function} Layered-window application.
 */
export function applyLayeredGain() {
  return (frame) => {
    for (let layer = 0; layer < 2; layer++) {
      applyLayeredGainScale(frame.layerWords[layer])
    }
    return frame
  }
}

/**
 * Run each prepared low-rate layer through only its forward MDCT.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Layered MDCT operation.
 */
export function transformLayers(context) {
  const scratch = context.bufferPool.encoder.scratch.layeredMdct
  return (frame) => {
    for (let layer = 0; layer < 2; layer++) {
      writeLayeredMdctOutputs(
        frame.layers[layer],
        frame.layerWords[layer],
        scratch
      )
    }
    return frame
  }
}

/**
 * Compose independent-channel signal analysis.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Analysis application.
 */
function analyzeIndependent(context) {
  return pipe(
    context,
    analyzeBands,
    planGain,
    prepareGainWindows,
    transformSpectrum,
    prepareReference,
    transformReference
  )
}

/**
 * Compose layered signal analysis.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Analysis application.
 */
function analyzeLayered(context) {
  return pipe(
    context,
    analyzeLayeredBands,
    planLayeredGain,
    applyLayeredGain,
    transformLayers
  )
}

/**
 * Compose joint-stereo signal analysis.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Analysis application.
 */
function analyzeJoint(context) {
  return pipe(
    context,
    analyzeLayeredBands,
    selectStereo,
    applyStereo,
    planLayeredGain,
    applyLayeredGain,
    transformLayers
  )
}

/**
 * Select signal analysis for the configured profile.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Analysis stage.
 */
export function analyze(context) {
  const analyzeMode = selectEncoderMode(
    context.profile,
    analyzeIndependent,
    analyzeLayered,
    analyzeJoint
  )
  return analyzeMode(context)
}
