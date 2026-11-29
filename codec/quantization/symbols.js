/** Carta3 retained-symbol materialization for independent and layered profiles. */

import { quantizeResidualSymbols } from './residual.js'

/**
 * Publish selected 132 kbps sound-unit candidates as final syntax.
 *
 * @returns {Function} Independent quantization operation.
 */
export function promoteSymbols() {
  return (frame) => {
    for (let channel = 0; channel < 2; channel++) {
      frame.soundUnits[channel].copyTo(frame.channelBlocks[channel])
    }
    return frame
  }
}

/**
 * Materialize one layer's retained residual symbols.
 *
 * @param {object} layer Transaction-local transformed layer state.
 * @param {object} allocation Completed structured allocation work.
 * @param {Int32Array} output Caller-owned retained symbol storage.
 * @returns {Int32Array} `output` after quantization.
 */
function quantizeLayer(layer, allocation, output) {
  output.fill(0)
  const activeBands = Math.max(0, Math.min(32, allocation.activeBandCount))
  for (let band = 0; band < activeBands; band++) {
    const mode = allocation.modes[band]
    if (mode !== 0) {
      quantizeResidualSymbols(
        layer.spectrum,
        band,
        mode,
        allocation.scaleFactors[band],
        output
      )
    }
  }
  return output
}

/**
 * Materialize both layers' retained residual symbols.
 *
 * @param {object} context Pipeline ownership context.
 * @returns {Function} Layered quantization operation.
 */
export function quantizeLayered(context) {
  const symbols = context.bufferPool.encoder.frame.layeredSymbols
  return (frame) => {
    for (let layer = 0; layer < 2; layer++) {
      quantizeLayer(
        frame.layers[layer],
        frame.layeredAllocationWork[layer],
        symbols[layer]
      )
    }
    frame.layeredSymbols = symbols
    return frame
  }
}
