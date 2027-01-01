// Generates cover.png (800x534) for gladys-shairport-sync: plain Node, no dependency.
// No logo: Shairport Sync has none, and the one of AirPlay belongs to Apple.
// Usage: node scripts/cover.mjs cover.png
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const W = 800;
const H = 534;
const px = Buffer.alloc(W * H * 3);
const set = (x, y, [r, g, b], a = 1) => {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 3;
  px[i] = px[i] * (1 - a) + r * a;
  px[i + 1] = px[i + 1] * (1 - a) + g * a;
  px[i + 2] = px[i + 2] * (1 - a) + b * a;
};

// Background: diagonal gradient, plum to night blue.
for (let y = 0; y < H; y += 1) {
  for (let x = 0; x < W; x += 1) {
    const t = (x / W + y / H) / 2;
    set(x, y, [92 - 58 * t, 38 + 8 * t, 98 + 10 * t]);
  }
}
const white = [255, 255, 255];

const disc = (cx, cy, r, color, alpha = 1) => {
  for (let y = Math.floor(cy - r - 1); y <= cy + r + 1; y += 1) {
    for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x += 1) {
      const a = Math.max(0, Math.min(1, r - Math.hypot(x - cx, y - cy) + 0.5));
      if (a > 0) set(x, y, color, a * alpha);
    }
  }
};
const box = (x0, y0, x1, y1, r, color, alpha = 1) => {
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const cx = Math.min(Math.max(x + 0.5, x0 + r), x1 - r);
      const cy = Math.min(Math.max(y + 0.5, y0 + r), y1 - r);
      const a = Math.max(0, Math.min(1, r - Math.hypot(x + 0.5 - cx, y + 0.5 - cy) + 0.5));
      if (a > 0) set(x, y, color, a * alpha);
    }
  }
};
disc(400, 267, 260, white, 0.04);

// The dashboard card.
box(110, 70, 690, 464, 28, [248, 249, 252]);
box(150, 112, 400, 130, 8, [200, 205, 215]);

const violet = [124, 58, 150];
const dark = [40, 44, 56];
const grey = [214, 218, 226];
const amber = [250, 176, 5];

// The cover of the album: a record.
box(150, 160, 370, 380, 16, violet);
disc(260, 270, 84, dark);
for (const r of [70, 56, 42]) {
  disc(260, 270, r, [70, 76, 92]);
  disc(260, 270, r - 2, dark);
}
disc(260, 270, 26, amber);
disc(260, 270, 6, white);

// Title, artist, and how far the track is.
box(410, 172, 620, 192, 10, dark);
box(410, 208, 540, 222, 7, [150, 156, 170]);
box(410, 262, 640, 270, 4, grey);
box(410, 262, 530, 270, 4, violet);
disc(530, 266, 10, violet);

// Previous, pause, next.
const triangle = (x, y, size, way, color) => {
  for (let i = 0; i <= size; i += 1) {
    const half = ((size - i) * 0.6) | 0;
    box(x + way * i, y - half, x + way * i + 1, y + half + 1, 0, color);
  }
};
disc(525, 332, 34, violet);
box(512, 316, 521, 348, 2, white);
box(529, 316, 538, 348, 2, white);
triangle(450, 332, 24, -1, dark);
triangle(600, 332, 24, 1, dark);

// The volume.
box(150, 412, 640, 420, 4, grey);
box(150, 412, 440, 420, 4, dark);
disc(440, 416, 11, dark);

// PNG encoding.
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8;
ihdr[9] = 2;
const raw = Buffer.alloc((W * 3 + 1) * H);
for (let y = 0; y < H; y += 1) {
  raw[y * (W * 3 + 1)] = 0;
  px.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3);
}
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
writeFileSync(process.argv[2] ?? 'cover.png', png);
console.log('cover', png.length, 'bytes');
