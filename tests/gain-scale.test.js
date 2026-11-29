import { describe, expect, it } from 'vitest'
import { GainRecord } from '../codec/state/gain.js'
import {
  applyInverseGainScale,
  applyLayeredGainScale,
  reconstructGainPairSignal,
  reconstructForwardGainScale,
} from '../codec/signal/gain.js'
import {
  LAYER_WORDS,
  PAIR_BLOCK_BASE_WORD,
  PAIR_BLOCK_GAIN_COUNT_WORD,
  PAIR_BLOCK_GAIN_LEVEL_OFFSET,
  RESIDUAL_DELAY_SAMPLES,
  SUBBAND_COUNT,
  TRANSFORM_MATRIX_BASE_WORD,
} from '../codec/core/constants.js'
import { GainScaleScratch } from '../codec/state/encoder.js'
import { float32FromBits, float32ToBits } from '../codec/utils.js'

/**
 * Test helper for record.
 *
 * @param {Array<[number, number]>} entries
 * @returns {GainRecord}
 */
function record(entries) {
  const result = new GainRecord()
  result.entries = entries.length
  entries.forEach(([location, level], index) => {
    result.locations[index] = location
    result.levels[index] = level
  })
  return result
}

describe('ATRAC3 forward gain scale', () => {
  it('produces unity for two inactive records', () => {
    const output = new Float32Array(512)
    expect(
      reconstructForwardGainScale(
        record([]),
        record([]),
        output,
        new Int32Array(64)
      )
    ).toBe(512)
    expect(output.every((value) => value === 1)).toBe(true)
  })

  it('matches the one-group descending reference transition', () => {
    const output = new Float32Array(512)
    reconstructForwardGainScale(
      record([]),
      record([[0, 5]]),
      output,
      new Int32Array(64)
    )
    expect(output[511]).toBe(1)
    expect(output[263]).toBe(Math.fround(2 ** -0.125))
    expect(output[256]).toBe(0.5)
    expect(output[255]).toBe(0.5)
  })

  it('rejects invalid gain indices', () => {
    expect(
      reconstructForwardGainScale(
        record([]),
        record([[0, 16]]),
        new Float32Array(512),
        new Int32Array(64)
      )
    ).toBeNull()
  })

  it('reconstructs and divides a complete gain-pair time signal', () => {
    const input = new Float32Array(256).fill(2)
    const overlap = new Float32Array(256).fill(4)
    const output = reconstructGainPairSignal(
      input,
      overlap,
      record([]),
      record([[0, 5]]),
      new Float32Array(512),
      new GainScaleScratch()
    )
    expect(output[0]).toBe(4)
    expect(output[255]).toBe(4)
    expect(output[511]).toBe(4)
  })

  it('scales every sample once across multi-point inverse gain transitions', () => {
    const forwardScale = new Float32Array(512)
    reconstructForwardGainScale(
      record([
        [0, 5],
        [1, 6],
      ]),
      record([]),
      forwardScale,
      new Int32Array(64)
    )
    const synthesis = {
      synthesisBuffer: new Float32Array(RESIDUAL_DELAY_SAMPLES + 1024).fill(1),
    }
    const pairTable = {
      starts: new Uint32Array([0, 8, 255, 0, 0, 0, 0, 0]),
      gains: new Uint32Array([5, 6, 4, 0, 0, 0, 0, 0]),
    }
    applyInverseGainScale(synthesis, 0, pairTable)
    for (let sample = 0; sample < 256; sample++) {
      const actual =
        synthesis.synthesisBuffer[
          RESIDUAL_DELAY_SAMPLES + sample * SUBBAND_COUNT
        ]
      expect(actual).toBeCloseTo(forwardScale[sample], 5)
    }
  })

  it('advances past all seven interpolated samples in layered gain scaling without overrunning overlap history', () => {
    const words = new Uint32Array(LAYER_WORDS)
    const oneBits = float32ToBits(1)
    for (let sample = 0; sample < 256; sample++) {
      words[TRANSFORM_MATRIX_BASE_WORD + sample * SUBBAND_COUNT] = oneBits
    }
    const sentinel = float32ToBits(42)
    words[0x800] = sentinel
    const pairBase = PAIR_BLOCK_BASE_WORD
    words[pairBase + 0] = 0
    words[pairBase + 1] = 31
    words[pairBase + PAIR_BLOCK_GAIN_LEVEL_OFFSET + 0] = 5
    words[pairBase + PAIR_BLOCK_GAIN_LEVEL_OFFSET + 1] = 6
    words[pairBase + PAIR_BLOCK_GAIN_LEVEL_OFFSET + 2] = 4
    words[pairBase + PAIR_BLOCK_GAIN_COUNT_WORD] = 2

    applyLayeredGainScale(words)
    expect(words[0x800]).toBe(sentinel)
    // Sample 7 (last of first 7-sample ramp: 5 -> 6 at 7/8) must NOT be double-scaled by level 6.
    const sample7 = float32FromBits(
      words[TRANSFORM_MATRIX_BASE_WORD + 7 * SUBBAND_COUNT]
    )
    const sample8 = float32FromBits(
      words[TRANSFORM_MATRIX_BASE_WORD + 8 * SUBBAND_COUNT]
    )
    expect(sample7).toBeCloseTo(2 ** (1 + 7 / 8), 5)
    expect(sample8).toBeCloseTo(4, 5)
  })
})
