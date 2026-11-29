/** Carta3 Audio Codec - Forward and inverse joint-stereo transforms. */

import {
  FRAME_SAMPLES,
  HALF_BITS,
  INTERPOLATION_STEP_BITS,
  RESIDUAL_DELAY_SAMPLES,
  SUBBAND_COUNT,
  UNITY_BITS,
} from '../core/constants.js'
import {
  JOINT_STEREO_GAIN_SCALES,
  JOINT_STEREO_PAIR_SCALES,
  JOINT_TRANSITION_SCALES,
} from '../core/tables.js'
import {
  float32Add,
  float32FromBits,
  float32Multiply,
  float32Subtract,
} from '../utils.js'

const interpolationStep = float32FromBits(INTERPOLATION_STEP_BITS)
const unity = float32FromBits(UNITY_BITS)
const half = float32FromBits(HALF_BITS)
const MODE_WEIGHTS = new Uint8Array([0, 2, 2, 1, 1])

/**
 * Convert one left/right coefficient pair to scaled mid/side form.
 *
 * @param {Float32Array} leftSpectrum
 * @param {Float32Array} rightSpectrum
 * @param {number} index
 * @param {number} ratio
 * @param {number} inverseScale
 * @nativeUnchecked The caller validates both complete spectra before conversion.
 */
function applyCoefficient(
  leftSpectrum,
  rightSpectrum,
  index,
  ratio,
  inverseScale
) {
  const left = leftSpectrum[index]
  const right = rightSpectrum[index]
  const mid = (left + right) * half
  const side = (left - ratio * mid) * inverseScale
  rightSpectrum[index] = Math.fround(side)
  leftSpectrum[index] = Math.fround(mid)
}

/**
 * Apply a fully selected decorrelation plan to two layer spectra.
 *
 * @param {object} state Analysis-complete joint-stereo transform plan.
 * @param {object[]} layers Two staged layer spectra, mutated in place.
 * @returns {object[]} The converted layers.
 */
export function applyJointStereoConversion(state, layers) {
  if (
    layers.length < 2 ||
    layers[0].spectrum.length < 1024 ||
    layers[1].spectrum.length < 1024
  ) {
    throw new RangeError('ATRAC3 joint stereo requires two 1024-line layers')
  }
  /** @type {Float32Array} */
  const leftSpectrum = layers[0].spectrum
  /** @type {Float32Array} */
  const rightSpectrum = layers[1].spectrum
  for (let stream = 0; stream < 4; stream++) {
    const mode = Math.abs(state.slotModes[stream])
    if (stream < state.ratioScaledSlotCount) {
      const hint = state.absoluteModeHints[stream]
      const currentWeight = MODE_WEIGHTS[mode]
      const nextWeight = MODE_WEIGHTS[mode + 1]
      const hintedWeight = MODE_WEIGHTS[hint]
      const hintedNextWeight = MODE_WEIGHTS[hint + 1]
      const selectedRatio = state.selectedRatios[stream]
      const previousRatio = state.transitionStartRatios[stream]
      const scaledRatio = float32Multiply(nextWeight, selectedRatio)
      const ratioStep =
        (previousRatio * hintedNextWeight - scaledRatio) * interpolationStep
      const weightStep = (hintedWeight - currentWeight) * interpolationStep
      for (let ramp = 0; ramp < 8; ramp++) {
        const relative = ramp - 8
        const scale = scaledRatio - relative * ratioStep
        const ratio = currentWeight - relative * weightStep
        applyCoefficient(
          leftSpectrum,
          rightSpectrum,
          stream + ramp * 4,
          ratio,
          unity / scale
        )
      }
      const steadyInverseScale = unity / scaledRatio
      for (let position = 8; position < 0x100; position++) {
        applyCoefficient(
          leftSpectrum,
          rightSpectrum,
          stream + position * 4,
          currentWeight,
          steadyInverseScale
        )
      }
      continue
    }

    let previousScaleIndex = state.previousOutputSelector
    let currentScaleIndex = state.outputSelector
    if (mode === 3) {
      previousScaleIndex &= 7
      currentScaleIndex &= 7
    } else if (mode === 1) {
      previousScaleIndex += 8
      currentScaleIndex += 8
    } else if (mode === 0) {
      previousScaleIndex = (previousScaleIndex ^ 8) + 8
      currentScaleIndex = (currentScaleIndex ^ 8) + 8
    }
    const previousScale = JOINT_TRANSITION_SCALES[previousScaleIndex]
    const currentScale = JOINT_TRANSITION_SCALES[currentScaleIndex]
    const scaleStep = (previousScale - currentScale) * interpolationStep
    for (let ramp = 0; ramp < 8; ramp++) {
      const index = stream + ramp * 4
      const sum = leftSpectrum[index] + rightSpectrum[index]
      const scale = currentScale - (ramp - 8) * scaleStep
      leftSpectrum[index] = float32Multiply(unity / scale, sum)
    }
    const inverseScale = unity / currentScale
    for (let position = 8; position < 0x100; position++) {
      const index = stream + position * 4
      const sum = leftSpectrum[index] + rightSpectrum[index]
      leftSpectrum[index] = float32Multiply(sum, inverseScale)
    }
  }
  return layers
}

/**
 * Prepare one complete signal decision from staged joint-header history.
 *
 * @param {object} header Staged current/prior joint-header history.
 * @param {object} mix Fixed destination mix product.
 * @returns {object} `mix` containing all previous/current scales.
 */
export function prepareDecoderJointStereoMix(header, mix) {
  for (let band = 0; band < 4; band++) {
    const scale = band * 2
    let previousPairFirst = 2
    let previousPairSecond = 2
    if (header.previousUnitMode < band) {
      previousPairFirst =
        JOINT_STEREO_PAIR_SCALES[header.previousPairScaleIndex]
      previousPairSecond =
        JOINT_STEREO_PAIR_SCALES[header.previousPairScaleIndex + 1]
    }
    let currentPairFirst = 2
    let currentPairSecond = 2
    if (header.unitMode < band) {
      currentPairFirst = JOINT_STEREO_PAIR_SCALES[header.pairScaleIndex]
      currentPairSecond = JOINT_STEREO_PAIR_SCALES[header.pairScaleIndex + 1]
    }
    const currentGain = header.gainScaleSelectors[band]
    const previousGain = header.previousGainScaleSelectors[band]
    mix.previousGains[scale] = JOINT_STEREO_GAIN_SCALES[previousGain] ?? 0
    mix.previousGains[scale + 1] =
      JOINT_STEREO_GAIN_SCALES[previousGain + 1] ?? 0
    mix.gains[scale] = JOINT_STEREO_GAIN_SCALES[currentGain] ?? 0
    mix.gains[scale + 1] = JOINT_STEREO_GAIN_SCALES[currentGain + 1] ?? 0
    mix.previousPairs[scale] = previousPairFirst
    mix.previousPairs[scale + 1] = previousPairSecond
    mix.pairs[scale] = currentPairFirst
    mix.pairs[scale + 1] = currentPairSecond
    mix.transitions[band] =
      currentGain !== previousGain ||
      previousPairFirst !== currentPairFirst ||
      previousPairSecond !== currentPairSecond
        ? 1
        : 0
  }
  return mix
}

/**
 * Apply one completed inverse mix across both staged decoder channels.
 *
 * @param {object[]} channels Two frame-owned decoder channel work images.
 * @param {object} mix Complete current-frame joint-stereo signal decision.
 * @returns {object[]} `channels` after signal-only stereo reconstruction.
 */
export function applyDecoderJointStereoMix(channels, mix) {
  const firstWork = channels[0].synthesisBuffer
  const secondWork = channels[1].synthesisBuffer
  for (let band = 0; band < 4; band++) {
    const scale = band * 2
    const previousGainFirst = mix.previousGains[scale]
    const previousGainSecond = mix.previousGains[scale + 1]
    const currentGainFirst = mix.gains[scale]
    const currentGainSecond = mix.gains[scale + 1]
    const previousPairFirst = mix.previousPairs[scale]
    const previousPairSecond = mix.previousPairs[scale + 1]
    const currentPairFirst = mix.pairs[scale]
    const currentPairSecond = mix.pairs[scale + 1]
    let mixRow = -0x100
    if (mix.transitions[band] !== 0) {
      const secondGainDelta = float32Subtract(
        currentGainSecond,
        previousGainSecond
      )
      const firstGainDelta = float32Subtract(
        currentGainFirst,
        previousGainFirst
      )
      mixRow = -8
      while (mixRow < 0) {
        const mixIndex =
          RESIDUAL_DELAY_SAMPLES + 8 * SUBBAND_COUNT + band + mixRow * 4
        const interpolation = Math.fround(mixRow)
        const firstInput = firstWork[mixIndex]
        const firstWeight = float32Add(
          float32Multiply(
            float32Multiply(interpolation, firstGainDelta),
            0.125
          ),
          currentGainFirst
        )
        const secondWeight = float32Add(
          currentGainSecond,
          float32Multiply(
            float32Multiply(secondGainDelta, 0.125),
            interpolation
          )
        )
        const blended = float32Add(
          float32Multiply(firstWeight, firstInput),
          float32Multiply(secondWeight, secondWork[mixIndex])
        )
        const firstPair = float32Add(
          float32Multiply(
            float32Multiply(
              interpolation,
              float32Subtract(currentPairFirst, previousPairFirst)
            ),
            0.125
          ),
          currentPairFirst
        )
        const secondPair = float32Add(
          float32Multiply(
            float32Multiply(
              float32Subtract(currentPairSecond, previousPairSecond),
              0.125
            ),
            interpolation
          ),
          currentPairSecond
        )
        firstWork[mixIndex] = float32Multiply(firstPair, blended)
        secondWork[mixIndex] = float32Multiply(
          float32Subtract(firstInput, blended),
          secondPair
        )
        mixRow++
      }
      mixRow = -0xf8
    }

    let index = band + mixRow * 4
    while (mixRow < 0) {
      const mixIndex = FRAME_SAMPLES + 138 + index
      const firstInput = firstWork[mixIndex]
      const mixed = float32Add(
        float32Multiply(currentGainFirst, firstInput),
        float32Multiply(currentGainSecond, secondWork[mixIndex])
      )
      firstWork[mixIndex] = float32Multiply(mixed, currentPairFirst)
      secondWork[mixIndex] = float32Multiply(
        float32Subtract(firstInput, mixed),
        currentPairSecond
      )
      index += 4
      mixRow++
    }
  }
  return channels
}
