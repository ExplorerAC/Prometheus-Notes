
function luminance(r, g, b) {
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

function distance(r, g, b, color) {
  return Math.max(Math.abs(r - color[0]), Math.abs(g - color[1]), Math.abs(b - color[2]));
}

function sampleBackground(data, width, height) {
  const bins = new Uint32Array(4096 * 4);
  const step = Math.max(2, Math.floor(Math.sqrt(width * height / 14000)));
  let dark = 0;
  let samples = 0;
  let mode = 0;
  for (let y = Math.round(height * 0.025); y < height * 0.975; y += step) {
    for (let x = Math.round(width * 0.025); x < width * 0.975; x += step) {
      const index = (y * width + x) * 4;
      const [r, g, b] = [data[index], data[index + 1], data[index + 2]];
      const bin = ((r >> 4) * 256 + (g >> 4) * 16 + (b >> 4)) * 4;
      bins[bin]++;
      bins[bin + 1] += r;
      bins[bin + 2] += g;
      bins[bin + 3] += b;
      if (bins[bin] > bins[mode]) mode = bin;
      if (luminance(r, g, b) < 127) dark++;
      samples++;
    }
  }
  const count = bins[mode] || 1;
  const color = [bins[mode + 1] / count, bins[mode + 2] / count, bins[mode + 3] / count];
  return { color, light: luminance(...color), darkRatio: dark / samples, confidence: count / samples };
}

function photographTiles(data, width, height, background) {
  const size = Math.max(20, Math.round(width / 36));
  const columns = Math.ceil(width / size);
  const rows = Math.ceil(height / size);
  const scores = new Float32Array(columns * rows);
  const foreground = new Float32Array(columns * rows);

  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const left = column * size;
      const top = row * size;
      const right = Math.min(width, left + size);
      const bottom = Math.min(height, top + size);
      const palette = new Set();
      let samples = 0;
      let different = 0;
      let continuous = 0;
      let hueSamples = 0;
      let hueRed = 0;
      let hueBlue = 0;
      let hueSquare = 0;
      let warmDetails = 0;
      for (let y = top + 2; y < bottom - 2; y += 3) {
        for (let x = left + 2; x < right - 2; x += 3) {
          const i = (y * width + x) * 4;
          const r = data[i], g = data[i + 1], b = data[i + 2];
          samples++;
          const diff = distance(r, g, b, background);
          if (diff < 21) continue;
          different++;
          const bin = (r >> 3) * 1024 + (g >> 3) * 32 + (b >> 3);
          palette.add(bin);
          const localChange = Math.abs(r - data[i + 8]) + Math.abs(g - data[i + 9]) + Math.abs(b - data[i + 10]);
          if (localChange >= 6 && localChange <= 92) continuous++;
          const red = (r - background[0] - g + background[1]) / diff;
          const blue = (b - background[2] - g + background[1]) / diff;
          hueSamples++;
          hueRed += red;
          hueBlue += blue;
          hueSquare += red * red + blue * blue;
          if (r > 65 && r < 242 && b > 38 && r - g >= 7 && r - g < 70 &&
              g >= b && g - b < 49 && r - g > (g - b) * 0.70) warmDetails++;
        }
      }
      // Flat fill, headings and line art rarely contain this many continuous tones.
      const tile = row * columns + column;
      foreground[tile] = samples && different / samples;
      const hueVariance = hueSamples
        ? hueSquare / hueSamples - (hueRed * hueRed + hueBlue * hueBlue) / (hueSamples * hueSamples) : 0;
      const naturalColors = hueVariance > 0.032 || warmDetails > samples * 0.16;
      if (different > samples * 0.45 && continuous > samples * 0.30 && naturalColors &&
          palette.size > Math.max(9, Math.min(24, samples * 0.14))) {
        scores[tile] = Math.min(1, continuous / samples * 2.9);
      }
    }
  }

  const mask = scores.slice();
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const i = row * columns + col;
      const adjacent = (col > 0 && scores[i - 1]) || (col + 1 < columns && scores[i + 1]) ||
        (row > 0 && scores[i - columns]) || (row + 1 < rows && scores[i + columns]);
      if (!adjacent) mask[i] = 0;
    }
  }
  let expanded = mask;
  // Carry a photo's colour into connected areas like a dark shirt or a shaded face.
  for (let pass = 0; pass < 4; pass++) {
    const next = expanded.slice();
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < columns; col++) {
        const i = row * columns + col;
        if (foreground[i] < 0.53) continue;
        const neighbor = Math.max(
          col ? expanded[i - 1] : 0,
          col + 1 < columns ? expanded[i + 1] : 0,
          row ? expanded[i - columns] : 0,
          row + 1 < rows ? expanded[i + columns] : 0
        );
        next[i] = Math.max(expanded[i], neighbor * 0.86);
      }
    }
    expanded = next;
  }
  return { mask: expanded, size, columns, rows };
}

function lightFrame(data, width, height, vertical) {
  const bands = new Uint8Array(vertical ? width : height);
  const length = vertical ? height : width;
  const sample = (line, at) => (vertical ? at * width + line : line * width + at) * 4;
  for (const direction of [1, -1]) {
    let line = direction === 1 ? 0 : bands.length - 1;
    for (let count = 0; count < bands.length * 0.035; count++, line += direction) {
      const middle = sample(line, Math.floor(length / 2));
      const color = [data[middle], data[middle + 1], data[middle + 2]];
      if (luminance(...color) < 175) break;
      let same = 0;
      let total = 0;
      for (let at = 2; at < length - 2; at += Math.max(2, Math.floor(length / 145))) {
        total++;
        const i = sample(line, at);
        if (distance(data[i], data[i + 1], data[i + 2], color) <= 13) same++;
      }
      if (same / total < 0.86) break;
      bands[line] = 1;
    }
  }
  return bands;
}

function negativeChannel(background) {
  const white = Math.max(132, 243 - background);
  return Array.from({ length: 256 }, (_, value) => {
    const ink = Math.max(0, Math.min(1, (value - background - 5) / white));
    return 255 * (1 - Math.pow(ink, 0.93));
  });
}

export function applyInkSaving(canvas) {
  const { width, height } = canvas;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const image = context.getImageData(0, 0, width, height);
  const data = image.data;
  const sample = sampleBackground(data, width, height);
  const darkPage = sample.darkRatio > 0.50 && sample.light < 130 && sample.confidence > 0.10;

  if (!darkPage) {
    if (sample.light < 217 || sample.confidence < 0.32) return;
    for (let i = 0; i < data.length; i += 4) {
      if (distance(data[i], data[i + 1], data[i + 2], sample.color) <= 7) {
        data[i] = data[i + 1] = data[i + 2] = 255;
      }
    }
    context.putImageData(image, 0, 0);
    return;
  }

  const { mask, size, columns, rows } = photographTiles(data, width, height, sample.color);
  const [red, green, blue] = sample.color.map(negativeChannel);
  const rowFrame = lightFrame(data, width, height, false);
  const columnFrame = lightFrame(data, width, height, true);
  const xTile = Float32Array.from({ length: width }, (_, x) => Math.max(0, Math.min(columns - 1, x / size - 0.5)));
  for (let y = 0; y < height; y++) {
    const tileY = Math.max(0, Math.min(rows - 1, y / size - 0.5));
    const row = Math.floor(tileY) * columns;
    const below = Math.min(row + columns, (rows - 1) * columns);
    const blendY = tileY % 1;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const diff = distance(r, g, b, sample.color);
      if (diff <= 8 || ((rowFrame[y] || columnFrame[x]) && luminance(r, g, b) > 167)) {
        data[i] = data[i + 1] = data[i + 2] = 255;
        continue;
      }
      const col = Math.floor(xTile[x]);
      const right = Math.min(col + 1, columns - 1);
      const blendX = xTile[x] % 1;
      const aboveWeight = mask[row + col] * (1 - blendX) + mask[row + right] * blendX;
      const belowWeight = mask[below + col] * (1 - blendX) + mask[below + right] * blendX;
      const photoBlend = aboveWeight * (1 - blendY) + belowWeight * blendY;
      const keepPhoto = Math.max(0, Math.min(1, (photoBlend - 0.12) * 1.27)) *
        Math.min(1, (diff - 8) / 11);
      const keepInk = 1 - keepPhoto;
      data[i] = red[r] * keepInk + r * keepPhoto;
      data[i + 1] = green[g] * keepInk + g * keepPhoto;
      data[i + 2] = blue[b] * keepInk + b * keepPhoto;
    }
  }
  context.putImageData(image, 0, 0);
}
