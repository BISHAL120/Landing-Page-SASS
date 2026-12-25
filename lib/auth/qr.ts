/**
 * Minimal QR Code encoder for authenticator enrolment URIs.
 *
 * Byte mode, ECC level M, versions 1-10 - enough for an otpauth:// URI with a
 * 160-bit secret (~130-170 chars). No external dependency: the repository has
 * no QR package and adding one for a single SVG data URI is not warranted.
 *
 * The implementation follows ISO/IEC 18004: finder/timing/alignment patterns,
 * Reed-Solomon over GF(256) with polynomial 0x11D, interleaved blocks, mask 0
 * (recorded in the format bits) and 4-module quiet zone.
 */

type BlockGroup = readonly [count: number, dataCodewords: number]

type VersionSpec = {
  totalCodewords: number
  ecPerBlock: number
  groups: readonly BlockGroup[]
  alignment: readonly number[]
}

// ECC level M block layout for versions 1-10.
const VERSIONS: readonly VersionSpec[] = [
  { totalCodewords: 26, ecPerBlock: 10, groups: [[1, 16]], alignment: [] },
  { totalCodewords: 44, ecPerBlock: 16, groups: [[1, 28]], alignment: [6, 18] },
  { totalCodewords: 70, ecPerBlock: 26, groups: [[1, 44]], alignment: [6, 22] },
  { totalCodewords: 100, ecPerBlock: 18, groups: [[2, 32]], alignment: [6, 26] },
  { totalCodewords: 134, ecPerBlock: 24, groups: [[2, 43]], alignment: [6, 30] },
  { totalCodewords: 172, ecPerBlock: 16, groups: [[4, 27]], alignment: [6, 34] },
  {
    totalCodewords: 196,
    ecPerBlock: 18,
    groups: [[4, 31]],
    alignment: [6, 22, 38],
  },
  {
    totalCodewords: 242,
    ecPerBlock: 22,
    groups: [[2, 38], [2, 39]],
    alignment: [6, 24, 42],
  },
  {
    totalCodewords: 292,
    ecPerBlock: 22,
    groups: [[3, 36], [2, 37]],
    alignment: [6, 26, 46],
  },
  {
    totalCodewords: 346,
    ecPerBlock: 26,
    groups: [[4, 43], [1, 44]],
    alignment: [6, 28, 50],
  },
]

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)

;(() => {
  let x = 1

  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1

    if (x & 0x100) {
      x ^= 0x11d
    }
  }

  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255]
  }
})()

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) {
    return 0
  }

  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function rsDivisor(degree: number): number[] {
  let coeffs = [1]

  for (let i = 0; i < degree; i += 1) {
    const next = new Array<number>(coeffs.length + 1).fill(0)
    const root = GF_EXP[i]

    for (let j = 0; j < coeffs.length; j += 1) {
      next[j] ^= gfMul(coeffs[j], root)
      next[j + 1] ^= coeffs[j]
    }

    coeffs = next
  }

  return coeffs.reverse()
}

function rsRemainder(data: readonly number[], degree: number): number[] {
  const divisor = rsDivisor(degree)
  const remainder = new Array<number>(data.length + degree).fill(0)

  for (let i = 0; i < data.length; i += 1) {
    remainder[i] = data[i]
  }

  for (let i = 0; i < data.length; i += 1) {
    const factor = remainder[i]

    if (factor === 0) {
      continue
    }

    for (let j = 0; j < divisor.length; j += 1) {
      remainder[i + j] ^= gfMul(divisor[j], factor)
    }
  }

  return remainder.slice(data.length)
}

class BitBuffer {
  bits: number[] = []

  append(value: number, length: number): void {
    for (let i = length - 1; i >= 0; i -= 1) {
      this.bits.push((value >>> i) & 1)
    }
  }
}

function dataCodewordCount(spec: VersionSpec): number {
  return spec.groups.reduce((total, [count, data]) => total + count * data, 0)
}

function capacityBytes(version: number, spec: VersionSpec): number {
  const countBits = version >= 10 ? 16 : 8
  return Math.floor((dataCodewordCount(spec) * 8 - 4 - countBits) / 8)
}

function encodeData(
  version: number,
  spec: VersionSpec,
  bytes: readonly number[]
): number[] {
  const buffer = new BitBuffer()
  buffer.append(0b0100, 4)
  buffer.append(bytes.length, version >= 10 ? 16 : 8)

  for (const byte of bytes) {
    buffer.append(byte, 8)
  }

  const capacityBits = dataCodewordCount(spec) * 8
  const terminator = Math.min(4, capacityBits - buffer.bits.length)
  buffer.append(0, terminator)

  while (buffer.bits.length % 8 !== 0) {
    buffer.bits.push(0)
  }

  const codewords: number[] = []

  for (let i = 0; i < buffer.bits.length; i += 8) {
    let byte = 0

    for (let j = 0; j < 8; j += 1) {
      byte = (byte << 1) | buffer.bits[i + j]
    }

    codewords.push(byte)
  }

  const padBytes = [0xec, 0x11]
  let padIndex = 0

  while (codewords.length < dataCodewordCount(spec)) {
    codewords.push(padBytes[padIndex % 2])
    padIndex += 1
  }

  return codewords
}

function interleaveBlocks(
  version: number,
  spec: VersionSpec,
  bytes: readonly number[]
): number[] {
  const data = encodeData(version, spec, bytes)
  const dataBlocks: number[][] = []
  let offset = 0

  for (const [count, dataSize] of spec.groups) {
    for (let i = 0; i < count; i += 1) {
      dataBlocks.push(data.slice(offset, offset + dataSize))
      offset += dataSize
    }
  }

  const eccBlocks = dataBlocks.map((block) =>
    rsRemainder(block, spec.ecPerBlock)
  )
  const maxData = Math.max(...dataBlocks.map((block) => block.length))
  const result: number[] = []

  for (let i = 0; i < maxData; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) {
        result.push(block[i])
      }
    }
  }

  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const block of eccBlocks) {
      result.push(block[i])
    }
  }

  return result
}

function formatBits(mask: number): number {
  // ECC M format indicator is 0b00.
  const data = (0b00 << 3) | (mask & 0b111)
  let bits = data << 10

  for (let i = 14; i >= 10; i -= 1) {
    if ((bits >>> i) & 1) {
      bits ^= 0x537 << (i - 10)
    }
  }

  return ((data << 10) | bits) ^ 0x5412
}

function versionBits(version: number): number {
  let bits = version << 12

  for (let i = 17; i >= 12; i -= 1) {
    if ((bits >>> i) & 1) {
      bits ^= 0x1f25 << (i - 12)
    }
  }

  return (version << 12) | bits
}

function mask0(x: number, y: number): boolean {
  return (x + y) % 2 === 0
}

function buildMatrix(version: number, spec: VersionSpec, bytes: readonly number[]) {
  const size = 17 + 4 * version
  const grid: boolean[][] = Array.from({ length: size }, () =>
    Array<boolean>(size).fill(false)
  )
  const isFunction: boolean[][] = Array.from({ length: size }, () =>
    Array<boolean>(size).fill(false)
  )

  const setFunction = (x: number, y: number, value: boolean) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return
    grid[y][x] = value
    isFunction[y][x] = true
  }

  const drawFinder = (originX: number, originY: number) => {
    for (let dy = -1; dy <= 7; dy += 1) {
      for (let dx = -1; dx <= 7; dx += 1) {
        const x = originX + dx
        const y = originY + dy

        if (x < 0 || y < 0 || x >= size || y >= size) continue

        const inFinder = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6
        const dark =
          inFinder &&
          (dx === 0 ||
            dx === 6 ||
            dy === 0 ||
            dy === 6 ||
            (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4))

        setFunction(x, y, dark)
      }
    }
  }

  drawFinder(0, 0)
  drawFinder(size - 7, 0)
  drawFinder(0, size - 7)

  // Timing patterns.
  for (let i = 0; i < size; i += 1) {
    if (!isFunction[6][i]) setFunction(i, 6, i % 2 === 0)
    if (!isFunction[i][6]) setFunction(6, i, i % 2 === 0)
  }

  // Alignment patterns.
  for (const row of spec.alignment) {
    for (const col of spec.alignment) {
      if (
        (row <= 8 && col <= 8) ||
        (row <= 8 && col >= size - 9) ||
        (row >= size - 9 && col <= 8)
      ) {
        continue
      }

      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const distance = Math.max(Math.abs(dx), Math.abs(dy))
          setFunction(col + dx, row + dy, distance !== 1)
        }
      }
    }
  }

  // Reserve format information areas; real bits are written after data.
  for (let i = 0; i <= 5; i += 1) setFunction(8, i, false)
  setFunction(8, 7, false)
  setFunction(8, 8, false)
  setFunction(7, 8, false)
  for (let i = 9; i < 15; i += 1) setFunction(14 - i, 8, false)
  for (let i = 0; i < 8; i += 1) setFunction(size - 1 - i, 8, false)
  for (let i = 8; i < 15; i += 1) setFunction(8, size - 15 + i, false)

  // Dark module.
  setFunction(8, size - 8, true)

  // Version information for versions >= 7.
  if (version >= 7) {
    const bits = versionBits(version)

    for (let i = 0; i < 18; i += 1) {
      const bit = ((bits >>> i) & 1) === 1
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      setFunction(a, b, bit)
      setFunction(b, a, bit)
    }
  }

  const codewords = interleaveBlocks(version, spec, bytes)
  const totalBits = codewords.length * 8
  let bitIndex = 0

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) {
      right = 5
    }

    for (let vertical = 0; vertical < size; vertical += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j
        const upward = ((right + 1) & 2) === 0
        const y = upward ? size - 1 - vertical : vertical

        if (isFunction[y][x]) {
          continue
        }

        let bit = false

        if (bitIndex < totalBits) {
          const codeword = codewords[Math.floor(bitIndex / 8)]
          bit = ((codeword >>> (7 - (bitIndex % 8))) & 1) === 1
        }

        grid[y][x] = bit
        bitIndex += 1
      }
    }
  }

  // Apply mask 0 to data modules.
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!isFunction[y][x] && mask0(x, y)) {
        grid[y][x] = !grid[y][x]
      }
    }
  }

  // Write format information for mask 0.
  const format = formatBits(0)
  const bit = (index: number) => ((format >>> index) & 1) === 1

  for (let i = 0; i <= 5; i += 1) {
    grid[i][8] = bit(i)
  }
  grid[7][8] = bit(6)
  grid[8][8] = bit(7)
  grid[8][7] = bit(8)
  for (let i = 9; i < 15; i += 1) {
    grid[8][14 - i] = bit(i)
  }

  for (let i = 0; i < 8; i += 1) {
    grid[8][size - 1 - i] = bit(i)
  }
  for (let i = 8; i < 15; i += 1) {
    grid[size - 15 + i][8] = bit(i)
  }
  grid[size - 8][8] = true

  return grid
}

export function encodeQrSvg(text: string): string {
  const bytes = [...new TextEncoder().encode(text)]
  let chosenVersion = -1

  for (let version = 1; version <= VERSIONS.length; version += 1) {
    const spec = VERSIONS[version - 1]

    if (bytes.length <= capacityBytes(version, spec)) {
      chosenVersion = version
      break
    }
  }

  if (chosenVersion === -1) {
    throw new Error("QR payload is too large for the supported versions.")
  }

  const spec = VERSIONS[chosenVersion - 1]
  const grid = buildMatrix(chosenVersion, spec, bytes)
  const size = grid.length
  const quiet = 4
  const viewSize = size + quiet * 2
  let path = ""

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (grid[y][x]) {
        path += `M${x + quiet},${y + quiet}h1v1h-1z`
      }
    }
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" shape-rendering="crispEdges">` +
    `<rect width="${viewSize}" height="${viewSize}" fill="#ffffff"/>` +
    `<path d="${path}" fill="#000000"/>` +
    `</svg>`
  )
}

export function encodeQrDataUri(text: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(encodeQrSvg(text))}`
}
