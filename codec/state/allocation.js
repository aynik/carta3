/** Carta3 Audio Codec - Structured layered allocation state. */

import { ALLOCATION_BAND_COUNT } from '../core/constants.js'

/**
 * Compact structured layered allocation state shared between allocation,
 * refinement, quantization, and syntax emission.
 *
 * @property {i32} activeBandCount Active residual band prefix length.
 * @property {i32} blockCount Active transform-block count.
 * @property {i32} toneMode Coded tone syntax mode.
 * @property {i32} toneRegionCount Coded tone-region count.
 * @nativeStable Own data descriptors and field order stay fixed after construction.
 */
export class AllocationWork {
  /** Allocate fixed-capacity residual band arrays and zeroed header fields. */
  constructor() {
    this.modes = new Int32Array(ALLOCATION_BAND_COUNT)
    this.scaleFactors = new Int32Array(ALLOCATION_BAND_COUNT)
    this.activeBandCount = 0
    this.blockCount = 0
    this.toneMode = 0
    this.toneRegionCount = 0
  }

  /**
   * Clear all allocation fields in place for reuse across candidates and frames.
   *
   * @returns {AllocationWork} This cleared allocation work.
   */
  reset() {
    this.modes.fill(0)
    this.scaleFactors.fill(0)
    this.activeBandCount = 0
    this.blockCount = 0
    this.toneMode = 0
    this.toneRegionCount = 0
    return this
  }

  /**
   * Copy all fields from another allocation work into this instance.
   *
   * @param {AllocationWork} source Source allocation work.
   * @returns {AllocationWork} This updated allocation work.
   */
  copyFrom(source) {
    this.modes.set(source.modes)
    this.scaleFactors.set(source.scaleFactors)
    this.activeBandCount = source.activeBandCount
    this.blockCount = source.blockCount
    this.toneMode = source.toneMode
    this.toneRegionCount = source.toneRegionCount
    return this
  }

  /**
   * Create an independent copy of this allocation work.
   *
   * @returns {AllocationWork} Cloned allocation work.
   */
  clone() {
    return new AllocationWork().copyFrom(this)
  }
}

/**
 * Create a zeroed low-rate allocation work instance.
 *
 * @returns {AllocationWork} Structured allocation and packing storage.
 */
export function createAllocationWork() {
  return new AllocationWork()
}
