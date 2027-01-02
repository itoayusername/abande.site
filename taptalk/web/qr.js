// Tiny QR encoder: byte mode, ECC level L, versions 1-10 (up to 271 bytes).
(() => {
  'use strict';
  // [ecc codewords per block, block count, total data codewords]
  const T = [[7,1,19],[10,1,34],[15,1,55],[20,1,80],[26,1,108],[18,2,136],[20,2,156],[24,2,194],[30,2,232],[18,4,274]];
  const ALIGN = [[],[6,18],[6,22],[6,26],[6,30],[6,34],[6,22,38],[6,24,42],[6,26,46],[6,28,50]];
  const EXP = [], LOG = [];
  for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
  const mul = (a, b) => a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0;

  function rs(data, n) {
    let gen = [1];
    for (let i = 0; i < n; i++) {
      const next = new Array(gen.length + 1).fill(0);
      gen.forEach((c, j) => { next[j] ^= c; next[j + 1] ^= mul(c, EXP[i]); });
      gen = next;
    }
    const rem = new Array(n).fill(0);
    for (const d of data) {
      const f = d ^ rem.shift(); rem.push(0);
      for (let i = 0; i < n; i++) rem[i] ^= mul(gen[i + 1], f);
    }
    return rem;
  }

  function bch(value, poly, bits) {
    let r = value << bits;
    const top = 31 - Math.clz32(poly);
    while (r && 31 - Math.clz32(r) >= top) r ^= poly << (31 - Math.clz32(r) - top);
    return (value << bits) | r;
  }

  function encode(text) {
    const bytes = new TextEncoder().encode(text);
    const v = T.findIndex(([, , cap], i) => bytes.length * 8 + 4 + (i < 9 ? 8 : 16) <= cap * 8) + 1;
    if (!v) throw new Error('Text too long for QR');
    const [ecLen, blocks, cap] = T[v - 1];
    const bits = [];
    const put = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    put(4, 4); put(bytes.length, v < 10 ? 8 : 16); bytes.forEach(b => put(b, 8));
    put(0, Math.min(4, cap * 8 - bits.length));
    while (bits.length % 8) bits.push(0);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
    for (let i = 0; data.length < cap; i++) data.push(i % 2 ? 0x11 : 0xec);

    const short = Math.floor(cap / blocks), longCount = cap % blocks;
    const dBlocks = [], eBlocks = [];
    for (let b = 0, p = 0; b < blocks; b++) {
      const len = short + (b >= blocks - longCount ? 1 : 0);
      dBlocks.push(data.slice(p, p + len)); p += len;
      eBlocks.push(rs(dBlocks[b], ecLen));
    }
    const out = [];
    for (let i = 0; i <= short; i++) dBlocks.forEach(b => { if (i < b.length) out.push(b[i]); });
    for (let i = 0; i < ecLen; i++) eBlocks.forEach(b => out.push(b[i]));

    const size = 17 + 4 * v;
    const m = Array.from({ length: size }, () => new Array(size).fill(null));
    const set = (r, c, d) => { if (r >= 0 && c >= 0 && r < size && c < size) m[r][c] = d ? 1 : 0; };
    for (const [R, C] of [[0, 0], [0, size - 7], [size - 7, 0]])
      for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
        const d = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        set(R + r, C + c, d !== 2 && d !== 4);
      }
    const al = ALIGN[v - 1];
    for (const r of al) for (const c of al) {
      if (m[r][c] !== null) continue;
      for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(r + y, c + x, Math.max(Math.abs(x), Math.abs(y)) !== 1);
    }
    for (let i = 8; i < size - 8; i++) { if (m[6][i] === null) set(6, i, i % 2 === 0); if (m[i][6] === null) set(i, 6, i % 2 === 0); }
    const fmt = bch(0b01000, 0x537, 10) ^ 0x5412; // ECC L, mask 0
    for (let i = 0; i < 15; i++) {
      const d = (fmt >> i) & 1;
      set(i < 6 ? i : i < 8 ? i + 1 : size - 15 + i, 8, d);
      set(8, i < 8 ? size - 1 - i : i < 9 ? 7 : 14 - i, d);
    }
    set(size - 8, 8, 1);
    if (v >= 7) {
      const info = bch(v, 0x1f25, 12);
      for (let i = 0; i < 18; i++) {
        const d = (info >> i) & 1, a = Math.floor(i / 3), b = size - 11 + (i % 3);
        set(a, b, d); set(b, a, d);
      }
    }
    let k = 0, up = true;
    for (let col = size - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (let i = 0; i < size; i++) {
        const r = up ? size - 1 - i : i;
        for (const c of [col, col - 1]) {
          if (m[r][c] !== null) continue;
          const bit = k < out.length * 8 ? (out[k >> 3] >> (7 - (k & 7))) & 1 : 0;
          k++;
          m[r][c] = bit ^ ((r + c) % 2 === 0 ? 1 : 0);
        }
      }
      up = !up;
    }
    return m;
  }

  window.drawQR = (canvas, text) => {
    const m = encode(text), q = 4, px = 6, n = m.length + q * 2;
    canvas.width = canvas.height = n * px;
    const g = canvas.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = '#000';
    m.forEach((row, r) => row.forEach((d, c) => { if (d) g.fillRect((c + q) * px, (r + q) * px, px, px); }));
  };
})();
