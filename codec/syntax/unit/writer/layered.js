/** Carta3 Audio Codec - Layered channel bitstream emission. */

import { CHANNEL_SYNC } from '../../../core/constants.js'
import { AllocationWorkView } from '../../../state/allocation.js'
import { BitCounter, BitWriter } from '../../bitstream.js'
import { packPairBlockGains } from '../../gain.js'
import {
  writeQuantizedResidualSymbols,
  writeResidualSymbols,
} from '../../residual.js'

/**
 * Reinterpret residual spectrum words as a zero-copy Float32 view.
 *
 * @param {Int32Array} words
 * @returns {Float32Array|null}
 */
function residualSpectrumView(words) {
  const allocation = new AllocationWorkView(words)
  const residual = allocation.residualSpectrum()
  if (!residual) return null
  return new Float32Array(residual.buffer, residual.byteOffset, residual.length)
}

/**
 * Traverse one complete layered channel through an arbitrary bit sink.
 *
 * @param {object} layer
 * @param {Int32Array} work
 * @param {object} sink
 * @param {Function} writeSymbols
 * @param {object} [options]
 * @returns {number}
 */
function writeLayeredChannel(
  layer,
  work,
  sink,
  writeSymbols,
  { previousOutput = 0, gainSelectors } = {}
) {
  const allocation = new AllocationWorkView(work)
  const unitCount = allocation.unitCount
  const unitMode = (unitCount - 1) & 3
  if (layer.jointSecondary) {
    if (gainSelectors?.length < 4) {
      throw new RangeError('ATRAC3 joint-stereo gain selectors are incomplete')
    }
    const first =
      (gainSelectors[1] + (gainSelectors[0] + previousOutput * 4) * 4) & 0xff
    const second =
      ((gainSelectors[3] + gainSelectors[2] * 4) * 16 + 0x0c + unitMode) & 0xff
    sink.write(first, 8)
    sink.write(second, 8)
  } else {
    sink.write(CHANNEL_SYNC, 6)
    sink.write(unitMode, 2)
  }

  packPairBlockGains(layer.pairBlocks, unitCount, sink)
  if (allocation.toneRegionCount !== 0) {
    throw new RangeError('Layered ATRAC3 tone emission is not yet ported')
  }
  sink.write(0, 5)

  const bandCount = allocation.activeBandCount
  if (!Number.isInteger(bandCount) || bandCount < 1 || bandCount > 32) {
    throw new RangeError('ATRAC3 spectrum group count must be in 1..32')
  }
  sink.write(bandCount - 1, 5)
  sink.write(0, 1)
  for (let band = 0; band < bandCount; band++) {
    sink.write(allocation.mode(band), 3)
  }
  for (let band = 0; band < bandCount; band++) {
    if (allocation.mode(band) !== 0) {
      sink.write(allocation.scaleFactor(band), 6)
    }
  }
  for (let band = 0; band < bandCount; band++) {
    const mode = allocation.mode(band)
    if (mode !== 0) {
      writeSymbols(band, mode, allocation.scaleFactor(band), sink)
    }
  }
  return sink.bitPosition
}

/**
 * Count one layered channel exactly without constructing a frame image.
 *
 * @param {object} layer Completed transformed layer state.
 * @param {Int32Array} work Completed allocation image.
 * @param {object} [options] Shared-layout header selectors.
 * @returns {number} Exact channel length in bits, starting at bit zero.
 */
export function countLayeredChannelBits(layer, work, options = {}) {
  const spectrum = residualSpectrumView(work)
  if (!spectrum) throw new RangeError('Missing ATRAC3 residual spectrum')
  return writeLayeredChannel(
    layer,
    work,
    new BitCounter(),
    (band, mode, scaleFactor, sink) =>
      writeResidualSymbols(spectrum, band, mode, scaleFactor, sink),
    options
  )
}

/**
 * Pack one layered channel. The caller owns frame clearing and atomic commit.
 * Tone syntax is currently rejected because the ported allocator emits none.
 *
 * @param {object} layer Completed transformed layer state.
 * @param {Int32Array} work Completed allocation image.
 * @param {Int32Array} symbols Retained residual symbols.
 * @param {number} outputOffsetBytes Byte-aligned frame destination offset.
 * @param {Uint8Array} output Caller-cleared complete frame image.
 * @param {object} [options] Shared-layout header selectors.
 * @returns {number} Absolute ending bit position in `output`.
 */
export function packLayeredChannel(
  layer,
  work,
  symbols,
  outputOffsetBytes,
  output,
  { previousOutput = 0, gainSelectors } = {}
) {
  if (!Number.isInteger(outputOffsetBytes) || outputOffsetBytes < 0) {
    throw new RangeError('ATRAC3 layered output offset must be non-negative')
  }
  const headerBytes = layer.jointSecondary ? 2 : 1
  if (outputOffsetBytes + headerBytes > output.length) {
    throw new RangeError('ATRAC3 layered channel header exceeds output')
  }
  const sink = new BitWriter(output, outputOffsetBytes * 8)
  return writeLayeredChannel(
    layer,
    work,
    sink,
    (band, mode, scaleFactor, outputSink) =>
      writeQuantizedResidualSymbols(
        symbols,
        band,
        mode,
        scaleFactor,
        outputSink
      ),
    {
      previousOutput,
      gainSelectors,
    }
  )
}
