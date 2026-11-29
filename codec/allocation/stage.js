/** Carta3 allocation stage and construction-selected mode solvers. */

import { measureResidualSource } from './source.js'
import { allocateSoundUnitCandidates } from './independent.js'
import { allocateJointLayers } from './budget.js'
import {
  applyResidualProposal,
  createResidualQualityProfile,
  measureResidualBandMeasures,
  refineResidual,
} from './refine.js'
import { allocateLayeredResidual } from './layered.js'
import { PAIR_BLOCK_GAIN_COUNT_WORD } from '../core/constants.js'
import { selectEncoderMode } from '../core/profiles.js'
import { countLayeredChannelBits } from '../syntax/unit/writer/layered.js'
import { pipe } from '../utils.js'

/**
 * Choose exact sound-unit syntax without publishing persistent state.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Independent solver.
 */
function allocateIndependent(context) {
  const { profile } = context
  const encoder = context.bufferPool.encoder
  const unitBits = (profile.bytesPerFrame / 2) * 8
  return (frame) => {
    const candidates = encoder.frame.soundUnitCandidates
    for (let channel = 0; channel < 2; channel++) {
      frame.channelBlocks[channel].copyTo(candidates[channel])
      encoder.frame.selectedSoundUnitBits[channel] =
        allocateSoundUnitCandidates(
          frame.spectra[channel],
          frame.referenceSpectra[channel],
          candidates[channel],
          encoder.scratch.allocation.candidateBlock,
          frame.previousGainRecords[channel],
          unitBits,
          encoder.scratch.allocation
        )
    }
    frame.soundUnits = candidates
    frame.soundUnitBits = encoder.frame.selectedSoundUnitBits
    return frame
  }
}

/**
 * Select a shared 66 kbps budget without writing the frame buffer.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Joint allocation operation.
 */
function shareBudget(context) {
  const encoder = context.bufferPool.encoder
  return (frame) => {
    const sourceBands = [
      measureResidualBandMeasures(frame.layers[0].spectrum),
      measureResidualBandMeasures(frame.layers[1].spectrum),
    ]
    const split = allocateJointLayers({
      layers: frame.layers,
      outputWorks: encoder.frame.layeredAllocations,
      candidateWorks: encoder.scratch.layeredAllocation.candidateWorks,
      residualSourceProfiles: encoder.scratch.layeredAllocation.sourceProfiles,
      jointStereo: frame.jointStereo,
      bytesPerFrame: context.profile.bytesPerFrame,
      measureLayerBits: countLayeredChannelBits,
      sourceBands,
    })
    frame.layeredOffsets = [0, split]
    frame.layeredAllocationWork = encoder.frame.layeredAllocations
    frame.layeredSourceBands = sourceBands
    return frame
  }
}

/**
 * Allocate the two independent 105 kbps residual layers.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Layer allocation operation.
 */
function allocateResidual(context) {
  const encoder = context.bufferPool.encoder
  return (frame) => {
    const stereoMode = frame.jointStereo.previousOutputSelector
    for (let layer = 0; layer < 2; layer++) {
      const state = frame.layers[layer]
      const profile = measureResidualSource(
        state,
        encoder.scratch.layeredAllocation.sourceProfiles[layer]
      )
      const work = encoder.frame.layeredAllocations[layer]
      work.reset()
      allocateLayeredResidual(
        state,
        profile,
        state.scaleFactorBandLimit,
        state.bitBudget,
        stereoMode,
        work
      )
    }
    frame.layeredAllocationWork = encoder.frame.layeredAllocations
    frame.layeredSourceBands = null
    return frame
  }
}

/**
 * Return whether gain syntax makes equal-rate stereo exchange unsafe.
 *
 * @param {object[]} states
 * @returns {boolean}
 */
function layeredHasGainPoints(states) {
  return states.some((state) =>
    state.pairBlocks.some((block) => block[PAIR_BLOCK_GAIN_COUNT_WORD] !== 0)
  )
}

/**
 * Refine completed layers and publish only a jointly viable proposal pair.
 *
 * @returns {Function} Residual finalization.
 */
export function finalizeLayered() {
  return (frame) => {
    const states = frame.layers
    const works = frame.layeredAllocationWork
    const sourceBands = frame.layeredSourceBands
    const canPropose = !layeredHasGainPoints(states)
    let canApply = true
    let hasProposal = false
    const proposals = [null, null]

    for (let layer = 0; layer < 2; layer++) {
      const qualityProfile =
        canPropose && canApply
          ? createResidualQualityProfile(
              states[layer],
              sourceBands ? sourceBands[layer] : undefined
            )
          : null
      const proposal = refineResidual(
        states[layer],
        works[layer],
        qualityProfile
      )
      proposals[layer] = proposal
      if (proposal) {
        hasProposal = true
        if (!proposal.strictlyImprovesAll) canApply = false
      }
    }

    if (hasProposal && canApply) {
      for (let layer = 0; layer < 2; layer++) {
        if (proposals[layer]) {
          applyResidualProposal(proposals[layer], works[layer])
        }
      }
    }
    return frame
  }
}

/**
 * Compose layered residual allocation and shared finalization.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Layered solver.
 */
function allocateLayered(context) {
  return pipe(context, allocateResidual, finalizeLayered)
}

/**
 * Compose joint-stereo shared budgeting and finalization.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Joint solver.
 */
function allocateJoint(context) {
  return pipe(context, shareBudget, finalizeLayered)
}

/**
 * Select retained representation and bit distribution for one analyzed frame.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Allocation stage.
 */
export function allocate(context) {
  const allocateMode = selectEncoderMode(
    context.profile,
    allocateIndependent,
    allocateLayered,
    allocateJoint
  )
  return allocateMode(context)
}
