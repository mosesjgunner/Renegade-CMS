/** Integer time primitives for VideoProject v2. Absolute boundaries round once, ties to even. */
export type RationalFrameRate = Readonly<{ numerator: bigint; denominator: bigint }>

const audioRate = 48_000n

function assertFrameRate(rate: RationalFrameRate) {
  if (rate.numerator <= 0n || rate.denominator <= 0n) {
    throw new RangeError('Frame rate must be positive.')
  }
}

export function divideRoundHalfEven(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new RangeError('Denominator must be positive.')
  const magnitude = numerator < 0n ? -numerator : numerator
  const whole = magnitude / denominator
  const twiceRemainder = (magnitude % denominator) * 2n
  const rounded =
    twiceRemainder > denominator || (twiceRemainder === denominator && whole % 2n === 1n)
      ? whole + 1n
      : whole
  return numerator < 0n ? -rounded : rounded
}

export function frameBoundaryToAudioSample(frame: bigint, rate: RationalFrameRate): bigint {
  assertFrameRate(rate)
  return divideRoundHalfEven(frame * rate.denominator * audioRate, rate.numerator)
}

export function audioSampleToFrameBoundary(sample: bigint, rate: RationalFrameRate): bigint {
  assertFrameRate(rate)
  return divideRoundHalfEven(sample * rate.numerator, rate.denominator * audioRate)
}
