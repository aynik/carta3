/** Carta3 Audio Codec - Layered channel bitstream emission. */

import { CHANNEL_SYNC } from '../../../core/constants.js'
import { BitCounter, BitWriter } from '../../bitstream.js'
import { packPairBlockGains } from '../../gain.js'
import {
  writeQuantizedResidualSymbols,
  writeResidualSymbols,
} from '../../residual.js'

/**
 * Traverse one complete layered channel through an arbitrary bit sink.
 *
 * @param {object} layer
 * @param {object} allocation
 * @param {BitWriter} sink
 * @param {Function} writeSymbols
 * @param {object} [options]
 * @returns {number}
 */
function writeLayeredChannel(
  layer,
  allocation,
  sink,
  writeSymbols,
  { previousOutput = 0, gainSelectors } = {}
) {
  const unitCount = allocation.blockCount >>> 0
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
  if (allocation.toneRegionCount >>> 0 !== 0) {
    throw new RangeError('Layered ATRAC3 tone emission is not yet ported')
  }
  sink.write(0, 5)

  const bandCount = Math.max(0, Math.min(32, allocation.activeBandCount))
  if (!Number.isInteger(bandCount) || bandCount < 1 || bandCount > 32) {
    throw new RangeError('ATRAC3 spectrum group count must be in 1..32')
  }
  const modes = allocation.modes
  const scaleFactors = allocation.scaleFactors
  sink.write(bandCount - 1, 5)
  sink.write(0, 1)
  for (let band = 0; band < bandCount; band++) {
    sink.write(modes[band], 3)
  }
  for (let band = 0; band < bandCount; band++) {
    if (modes[band] !== 0) {
      sink.write(scaleFactors[band], 6)
    }
  }
  for (let band = 0; band < bandCount; band++) {
    const mode = modes[band]
    if (mode !== 0) {
      writeSymbols(band, mode, scaleFactors[band], sink)
    }
  }
  return sink.bitPosition
}

/**
 * Count one layered channel exactly without constructing a frame image.
 *
 * @param {object} layer Completed transformed layer state.
 * @param {object} allocation Completed allocation work.
 * @param {object} [options] Shared-layout header selectors.
 * @returns {number} Exact channel length in bits, starting at bit zero.
 */
export function countLayeredChannelBits(layer, allocation, options = {}) {
  const spectrum = layer.spectrum
  if (!spectrum || spectrum.length < 1024) {
    throw new RangeError('Missing ATRAC3 residual spectrum')
  }
  return writeLayeredChannel(
    layer,
    allocation,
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
 * @param {object} allocation Completed allocation work.
 * @param {Int32Array} symbols Retained residual symbols.
 * @param {number} outputOffsetBytes Byte-aligned frame destination offset.
 * @param {Uint8Array} output Caller-cleared complete frame image.
 * @param {object} [options] Shared-layout header selectors.
 * @returns {number} Absolute ending bit position in `output`.
 */
export function packLayeredChannel(
  layer,
  allocation,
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
    allocation,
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
