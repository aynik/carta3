/** Carta3 Audio Codec - Reusable typed-array ownership. */

import {
  EncoderFrameState,
  EncoderState,
  GainAnalysisScratch,
  GainScaleScratch,
  MdctScratch,
  QmfAnalysisScratch,
  SoundUnitAllocationScratch,
} from './encoder.js'
import { DecoderFrameState } from './decoder.js'
import {
  LayeredAllocationScratch,
  LayeredGainScratch,
  LayeredMdctScratch,
} from './layered.js'
import {
  BITSTREAM_PADDING_BYTES,
  MAX_CHANNELS,
  MAX_CODED_FRAME_BYTES,
} from '../core/constants.js'

/**
 * Lazily own mode-specific encoder scratch so 132 kbps and 66/105 kbps streams
 * only materialize the scratch required by the active mode.
 */
class EncoderScratchPool {
  /** Allocate shared QMF scratch and defer mode-specific owners. */
  constructor() {
    this.qmf = new QmfAnalysisScratch()
    this._mdct = null
    this._gainScale = null
    this._gainAnalysis = null
    this._allocation = null
    this._layeredAllocation = null
    this._layeredGain = null
    this._layeredMdct = null
  }

  /** @returns {MdctScratch[]} Independent MDCT scratch per channel. */
  get mdct() {
    if (this._mdct === null) {
      this._mdct = Array.from({ length: MAX_CHANNELS }, () => new MdctScratch())
    }
    return this._mdct
  }

  /** @returns {GainScaleScratch} Independent gain-scale scratch. */
  get gainScale() {
    if (this._gainScale === null) this._gainScale = new GainScaleScratch()
    return this._gainScale
  }

  /** @returns {GainAnalysisScratch} Independent gain-analysis scratch. */
  get gainAnalysis() {
    if (this._gainAnalysis === null) {
      this._gainAnalysis = new GainAnalysisScratch()
    }
    return this._gainAnalysis
  }

  /** @returns {SoundUnitAllocationScratch} Independent allocation scratch. */
  get allocation() {
    if (this._allocation === null) {
      this._allocation = new SoundUnitAllocationScratch()
    }
    return this._allocation
  }

  /** @returns {LayeredAllocationScratch} Layered allocation scratch. */
  get layeredAllocation() {
    if (this._layeredAllocation === null) {
      this._layeredAllocation = new LayeredAllocationScratch()
    }
    return this._layeredAllocation
  }

  /** @returns {LayeredGainScratch} Layered gain-analysis scratch. */
  get layeredGain() {
    if (this._layeredGain === null) {
      this._layeredGain = new LayeredGainScratch()
    }
    return this._layeredGain
  }

  /** @returns {LayeredMdctScratch} Layered MDCT scratch. */
  get layeredMdct() {
    if (this._layeredMdct === null) {
      this._layeredMdct = new LayeredMdctScratch()
    }
    return this._layeredMdct
  }
}

/**
 * Allocate profile-neutral encoder state, transaction, and scratch storage.
 *
 * @returns {object}
 */
function createEncoderPool() {
  return {
    state: new EncoderState(),
    frame: new EncoderFrameState(),
    scratch: new EncoderScratchPool(),
  }
}

/**
 * Allocate profile-neutral decoder state, transaction, and scratch storage.
 *
 * @returns {object}
 */
function createDecoderPool() {
  return {
    state: null,
    frame: new DecoderFrameState(),
    scratch: {
      paddedFrame: new Uint8Array(
        MAX_CODED_FRAME_BYTES + BITSTREAM_PADDING_BYTES
      ),
    },
  }
}

/**
 * Own reusable codec storage according to the lifetime of its contents.
 *
 * - `state` is committed history with meaning across successful frames;
 * - `frame` is the detached transaction and named data passed between stages;
 * - `scratch` is private to one algorithm call and carries no stage meaning.
 *
 * Complex storage is represented by classes in `codec/state`. Raw buffers that
 * need no invariants or behavior are allocated here at their ownership site.
 */
export class BufferPool {
  /** Prepare lazy profile-neutral encoder and decoder storage owners. */
  constructor() {
    this._encoder = null
    this._decoder = null
  }

  /**
   * Lazily allocate and return reusable encoder storage.
   *
   * @returns {object}
   */
  get encoder() {
    if (this._encoder === null) this._encoder = createEncoderPool()
    return this._encoder
  }

  /**
   * Lazily allocate and return reusable decoder storage.
   *
   * @returns {object}
   */
  get decoder() {
    if (this._decoder === null) this._decoder = createDecoderPool()
    return this._decoder
  }
}
