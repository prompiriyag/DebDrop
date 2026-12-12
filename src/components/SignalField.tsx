import { useEffect, useRef, type RefObject } from "react";
import { ROOM_CODE_EVENT, type RoomCodeDetail } from "../lib/roomCode";

/**
 * Animated background for the home page: a dot matrix that data moves across.
 * Packets travel along the grid lines and turn at right angles, lighting the dots they pass,
 * and the pointer warms the dots under it. Clicking empty space broadcasts: packets leave in
 * four directions and branch at crossings. When a room is created, the dots in the middle grow
 * into its code. Everything stays square, on the grid: there are no circles.
 * Dots behind `quietRef` (the headline and button) stay dim so text stays readable.
 * With reduced motion it draws the still grid once.
 */

const GAP = 26;
const TRAIL = 230;
const DECAY_SECONDS = 1.1;

// Broadcast on click.
const FLOOD_SPEED = 230;
const FLOOD_TRAIL = 90;
const FLOOD_MAX_PACKETS = 64;
const FLOOD_MAX_HOPS = 9;

// Room code: a 13x13 grid of dots that grow into squares, from the centre outwards.
// At 26 px a module it is about 330 px across, which still fits a 390 px phone.
const CODE_SIZE = 13;
const CODE_STAGGER = 0.05; // seconds per module of distance from the centre
const CODE_GROW = 0.4;
const CODE_HOLD = 0.3;
const CODE_MODULE = 16;

interface Point {
  x: number;
  y: number;
}
interface Flood {
  /** Grid crossings already reached, so branches never double back. */
  visited: Set<number>;
  count: number;
}
interface Packet {
  x: number;
  y: number;
  dx: number;
  dy: number;
  speed: number;
  path: Point[];
  age: number;
  life: number;
  /** Set on broadcast packets: they branch at crossings instead of turning at random. */
  flood?: Flood;
  gen?: number;
  hops?: number;
}
interface RoomCode {
  ci: number;
  cj: number;
  bits: Uint8Array;
  delay: Float32Array;
  end: number;
  t: number;
  done: () => void;
  finished: boolean;
}

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const easeOut = (t: number) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The room code's pattern: three finder squares with a quiet border, like a real QR code,
 * and 61 data cells filled from a hash of the whole room id, so every room draws a different one.
 * It is decoration, not a scannable code: the room page shows the real QR code next.
 */
function codeBits(seed: string): Uint8Array {
  const N = CODE_SIZE;
  // FNV-1a hash of the id seeds a small generator (mulberry32), so every cell depends on every character.
  let state = 2166136261;
  for (let i = 0; i < seed.length; i++) state = Math.imul(state ^ seed.charCodeAt(i), 16777619);
  const nextBit = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 31;
  };
  const finder = (r: number, c: number, r0: number, c0: number) => {
    const a = r - r0;
    const b = c - c0;
    if (a < -1 || b < -1 || a > 5 || b > 5) return -1;
    if (a < 0 || b < 0 || a > 4 || b > 4) return 0;
    return a === 0 || b === 0 || a === 4 || b === 4 || (a === 2 && b === 2) ? 1 : 0;
  };
  const bits = new Uint8Array(N * N);
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      let bit = -1;
      for (const [r0, c0] of [
        [0, 0],
        [0, N - 5],
        [N - 5, 0],
      ] as const) {
        const f = finder(r, c, r0, c0);
        if (f >= 0) bit = f;
      }
      bits[r * N + c] = bit < 0 ? nextBit() : bit;
    }
  }
  return bits;
}

function readColors() {
  const s = getComputedStyle(document.documentElement);
  return {
    ink: s.getPropertyValue("--ink").trim() || "#12171c",
    accent: s.getPropertyValue("--accent").trim() || "#0a7a5f",
  };
}

export default function SignalField({ quietRef }: { quietRef: RefObject<HTMLElement | null> }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    let colors = readColors();

    let w = 0;
    let h = 0;
    let cols = 0;
    let rows = 0;
    let ox = 0;
    let oy = 0;
    let energy = new Float32Array(0);
    let vis = new Float32Array(0);
    const packets: Packet[] = [];
    let code: RoomCode | null = null;
    let pointer: Point | null = null;
    let spawnTimer = 0;
    let frame = 0;
    let last = 0;

    const dotX = (i: number) => ox + i * GAP;
    const dotY = (j: number) => oy + j * GAP;
    const visAt = (x: number, y: number) => {
      const i = Math.round((x - ox) / GAP);
      const j = Math.round((y - oy) / GAP);
      if (i < 0 || j < 0 || i >= cols || j >= rows) return 0;
      return vis[j * cols + i] ?? 0;
    };

    const computeVisibility = () => {
      const c = canvas.getBoundingClientRect();
      const q = quietRef.current?.getBoundingClientRect();
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
          const x = dotX(i);
          const y = dotY(j);
          let v = 1;
          if (q) {
            const left = q.left - c.left - 24;
            const top = q.top - c.top - 24;
            const right = left + q.width + 48;
            const bottom = top + q.height + 48;
            const dx = Math.max(left - x, 0, x - right);
            const dy = Math.max(top - y, 0, y - bottom);
            v = 0.22 + 0.78 * smooth(Math.hypot(dx, dy) / 140);
          }
          // Fade out towards the bottom so the field melts into the page.
          v *= smooth((h - y) / (h * 0.32));
          vis[j * cols + i] = v;
        }
      }
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = rect.width;
      h = rect.height;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // An odd number of columns, so one column of dots runs down the exact centre of the page
      // and the room code, centred on it, is never half a step off.
      const side = Math.ceil(w / 2 / GAP);
      cols = side * 2 + 1;
      ox = w / 2 - side * GAP;
      rows = Math.ceil(h / GAP) + 1;
      oy = (h - (rows - 1) * GAP) / 2;
      energy = new Float32Array(cols * rows);
      vis = new Float32Array(cols * rows);
      computeVisibility();
      if (reduced) draw();
    };

    const bump = (x: number, y: number, radius: number, amount: number) => {
      const i0 = Math.max(0, Math.floor((x - ox - radius) / GAP));
      const i1 = Math.min(cols - 1, Math.ceil((x - ox + radius) / GAP));
      const j0 = Math.max(0, Math.floor((y - oy - radius) / GAP));
      const j1 = Math.min(rows - 1, Math.ceil((y - oy + radius) / GAP));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const d = Math.hypot(dotX(i) - x, dotY(j) - y);
          if (d >= radius) continue;
          const k = j * cols + i;
          const e = amount * (1 - d / radius);
          if (e > (energy[k] ?? 0)) energy[k] = e;
        }
      }
    };

    const spawnPacket = () => {
      const horizontal = Math.random() < 0.5;
      const forward = Math.random() < 0.5;
      let x: number;
      let y: number;
      if (horizontal) {
        y = dotY(Math.floor(rand(1, rows - 2)));
        x = forward ? dotX(0) - GAP : dotX(cols - 1) + GAP;
      } else {
        x = dotX(Math.floor(rand(1, cols - 1)));
        y = forward ? dotY(0) - GAP : dotY(rows - 1) + GAP;
      }
      const dx = horizontal ? (forward ? 1 : -1) : 0;
      const dy = horizontal ? 0 : forward ? 1 : -1;
      packets.push({ x, y, dx, dy, speed: rand(65, 130), path: [{ x, y }], age: 0, life: rand(5, 9) });
    };

    const light = (i: number, j: number, amount: number) => {
      if (i < 0 || j < 0 || i >= cols || j >= rows) return;
      const k = j * cols + i;
      if (amount > (energy[k] ?? 0)) energy[k] = amount;
    };

    // Turns only inside the grid, so packets never run along the hidden edges.
    const insideGrid = (i: number, j: number) => i >= 1 && j >= 1 && i <= cols - 2 && j <= rows - 3;

    // A broadcast: one packet in each direction from the nearest crossing.
    const startFlood = (x: number, y: number) => {
      const i = clamp(Math.round((x - ox) / GAP), 1, cols - 2);
      const j = clamp(Math.round((y - oy) / GAP), 1, rows - 3);
      const px = dotX(i);
      const py = dotY(j);
      const flood: Flood = { visited: new Set([j * cols + i]), count: 4 };
      light(i, j, 1);
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        packets.push({ x: px, y: py, dx, dy, speed: FLOOD_SPEED, path: [{ x: px, y: py }], age: 0, life: Infinity, flood, gen: 0, hops: 0 });
      }
    };
    // One broadcast at a time: a click while one is still spreading does nothing.
    const broadcasting = () => packets.some((p) => p.flood);

    const startCode = (detail: RoomCodeDetail) => {
      const N = CODE_SIZE;
      const half = (N - 1) / 2;
      // Too narrow or short to show it whole (a 320 px phone): skip it and open the room straight away.
      if ((N - 1) * GAP + CODE_MODULE > w - 16 || rows < N + 3) return false;
      // Centred on the stage, level with the headline block it replaces.
      const c = canvas.getBoundingClientRect();
      const q = quietRef.current?.getBoundingClientRect();
      const cx = w / 2;
      const cy = q ? q.top - c.top + q.height / 2 : h / 2;
      const ci = clamp(Math.round((cx - ox) / GAP), 1 + half, cols - 2 - half);
      const cj = clamp(Math.round((cy - oy) / GAP), 1 + half, rows - 3 - half);
      const delay = new Float32Array(N * N);
      let end = 0;
      for (let r = 0; r < N; r++) {
        for (let col = 0; col < N; col++) {
          const d = Math.hypot(r - half, col - half) * CODE_STAGGER;
          delay[r * N + col] = d;
          end = Math.max(end, d);
        }
      }
      code = { ci, cj, bits: codeBits(detail.seed), delay, end: end + CODE_GROW + CODE_HOLD, t: 0, done: detail.done, finished: false };
      return true;
    };

    const step = (dt: number) => {
      const fade = Math.exp(-dt / DECAY_SECONDS);
      for (let k = 0; k < energy.length; k++) energy[k] = (energy[k] ?? 0) * fade;

      const target = Math.round(Math.min(14, Math.max(4, (w * h) / 85000)));
      spawnTimer -= dt;
      if (packets.length < target && spawnTimer <= 0) {
        spawnPacket();
        spawnTimer = rand(0.4, 1.2);
      }

      for (let p = packets.length - 1; p >= 0; p--) {
        const pk = packets[p]!;
        pk.age += dt;
        let move = pk.speed * dt;
        while (move > 0) {
          // Distance to the next grid intersection along the current direction.
          const along = pk.dx !== 0 ? (pk.x - ox) / GAP : (pk.y - oy) / GAP;
          const dir = pk.dx !== 0 ? pk.dx : pk.dy;
          const next = dir > 0 ? Math.floor(along + 1e-6) + 1 : Math.ceil(along - 1e-6) - 1;
          const toNext = Math.abs(next - along) * GAP;
          if (move < toNext) {
            pk.x += pk.dx * move;
            pk.y += pk.dy * move;
            move = 0;
          } else {
            pk.x += pk.dx * toNext;
            pk.y += pk.dy * toNext;
            move -= toNext;
            pk.path.push({ x: pk.x, y: pk.y });
            if (pk.path.length > 14) pk.path.shift();
            const ni = Math.round((pk.x - ox) / GAP);
            const nj = Math.round((pk.y - oy) / GAP);
            const inside = insideGrid(ni, nj);
            if (pk.flood) {
              const gen = pk.gen ?? 0;
              const hops = pk.hops ?? 0;
              const key = nj * cols + ni;
              // A branch stops where another got first, at the edge, or after its last hop.
              if (pk.flood.visited.has(key) || !inside || hops >= FLOOD_MAX_HOPS - gen) {
                pk.life = 0;
                light(ni, nj, 0.9);
                break;
              }
              pk.flood.visited.add(key);
              pk.hops = hops + 1;
              // Branch at the crossing, less often the further the message has gone.
              for (const sign of [-1, 1]) {
                if (pk.flood.count < FLOOD_MAX_PACKETS && Math.random() < 0.42 * 0.8 ** gen) {
                  pk.flood.count++;
                  packets.push({
                    x: pk.x, y: pk.y, dx: pk.dy * sign, dy: pk.dx * sign, speed: pk.speed, path: [{ x: pk.x, y: pk.y }],
                    age: 0, life: Infinity, flood: pk.flood, gen: gen + 1, hops: 0,
                  });
                }
              }
            } else if (inside && Math.random() < 0.16) {
              const sign = Math.random() < 0.5 ? -1 : 1;
              const ndx = pk.dy * sign;
              const ndy = pk.dx * sign;
              pk.dx = ndx;
              pk.dy = ndy;
            }
          }
        }
        // A broadcast branch that has stopped is gone at once; its last dot stays lit and fades.
        if (pk.flood && pk.life === 0) {
          packets.splice(p, 1);
          continue;
        }
        bump(pk.x, pk.y, pk.flood ? 30 : 38, 1);
        const outside = pk.x < -GAP * 3 || pk.y < -GAP * 3 || pk.x > w + GAP * 3 || pk.y > h + GAP * 3;
        if (pk.age > pk.life + 1 || outside) packets.splice(p, 1);
      }

      if (code) {
        code.t += dt;
        const N = CODE_SIZE;
        const half = (N - 1) / 2;
        // A soft front of lit dots runs just ahead of the squares as they grow.
        for (let k = 0; k < N * N; k++) {
          const since = code.t - (code.delay[k] ?? 0);
          if (since >= 0 && since < 0.12) {
            const col = k % N;
            light(code.ci - half + col, code.cj - half + (k - col) / N, 0.65);
          }
        }
        if (!code.finished && code.t >= code.end) {
          code.finished = true;
          code.done();
        }
      }

      if (pointer) bump(pointer.x, pointer.y, 80, 0.5);
    };

    const LEVELS = 6;
    const draw = () => {
      // Clear the whole bitmap: with a fractional height, clearing w x h leaves the last pixel row behind.
      ctx.clearRect(0, 0, w + 2, h + 2);

      // Resting dots, grouped by brightness so each group is one fill call.
      ctx.fillStyle = colors.ink;
      for (let level = 1; level <= 4; level++) {
        ctx.beginPath();
        for (let k = 0; k < vis.length; k++) {
          const v = vis[k] ?? 0;
          if (Math.ceil(v * 4) !== level) continue;
          const i = k % cols;
          const j = (k - i) / cols;
          ctx.rect(dotX(i) - 0.75, dotY(j) - 0.75, 1.5, 1.5);
        }
        ctx.globalAlpha = 0.22 * (level / 4);
        ctx.fill();
      }

      // Lit dots.
      ctx.fillStyle = colors.accent;
      for (let level = 1; level <= LEVELS; level++) {
        ctx.beginPath();
        const size = 1.5 + (level / LEVELS) * 2.6;
        for (let k = 0; k < energy.length; k++) {
          const e = (energy[k] ?? 0) * (vis[k] ?? 0);
          if (e < 0.05 || Math.ceil(e * LEVELS) !== level) continue;
          const i = k % cols;
          const j = (k - i) / cols;
          ctx.rect(dotX(i) - size / 2, dotY(j) - size / 2, size, size);
        }
        ctx.globalAlpha = 0.25 + 0.75 * (level / LEVELS);
        ctx.fill();
      }

      // Packets: a fading trail that follows the turns, then a bright head.
      ctx.strokeStyle = colors.accent;
      ctx.lineWidth = 1.5;
      ctx.lineCap = "round";
      for (const pk of packets) {
        const life = pk.flood ? 1 : Math.min(1, pk.age / 0.4) * (1 - smooth((pk.age - pk.life) / 1));
        const v = visAt(pk.x, pk.y) * life;
        if (v <= 0.01) continue;
        const trail = pk.flood ? FLOOD_TRAIL : TRAIL;
        let travelled = 0;
        let hx = pk.x;
        let hy = pk.y;
        for (let s = pk.path.length - 1; s >= 0 && travelled < trail; s--) {
          const pt = pk.path[s]!;
          const seg = Math.hypot(hx - pt.x, hy - pt.y);
          const pieces = Math.max(1, Math.ceil(seg / 6));
          for (let n = 0; n < pieces && travelled < TRAIL; n++) {
            const ax = hx + ((pt.x - hx) * n) / pieces;
            const ay = hy + ((pt.y - hy) * n) / pieces;
            const bx = hx + ((pt.x - hx) * (n + 1)) / pieces;
            const by = hy + ((pt.y - hy) * (n + 1)) / pieces;
            travelled += seg / pieces;
            ctx.globalAlpha = 0.85 * life * visAt(ax, ay) * (1 - travelled / trail);
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.lineTo(bx, by);
            ctx.stroke();
          }
          hx = pt.x;
          hy = pt.y;
        }
        ctx.fillStyle = colors.accent;
        ctx.globalAlpha = v;
        ctx.fillRect(pk.x - 2.5, pk.y - 2.5, 5, 5);
      }

      // The room code, drawn over everything: each dark module grows from its dot into a square.
      if (code) {
        const N = CODE_SIZE;
        const half = (N - 1) / 2;
        ctx.fillStyle = colors.accent;
        for (let k = 0; k < N * N; k++) {
          if (!code.bits[k]) continue;
          const grow = easeOut((code.t - (code.delay[k] ?? 0)) / CODE_GROW);
          if (grow <= 0) continue;
          const col = k % N;
          const size = 1.5 + (CODE_MODULE - 1.5) * grow;
          ctx.globalAlpha = 0.35 + 0.65 * grow;
          ctx.fillRect(dotX(code.ci - half + col) - size / 2, dotY(code.cj - half + (k - col) / N) - size / 2, size, size);
        }
      }
      ctx.globalAlpha = 1;
    };

    const tick = (time: number) => {
      const dt = last ? Math.min(0.05, (time - last) / 1000) : 0;
      last = time;
      step(dt);
      draw();
      frame = requestAnimationFrame(tick);
    };

    const onPointer = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const c = canvas.getBoundingClientRect();
      const x = e.clientX - c.left;
      const y = e.clientY - c.top;
      pointer = x >= 0 && y >= 0 && x <= w && y <= h ? { x, y } : null;
    };
    // Clicking empty space broadcasts from that spot, once the last broadcast has finished.
    const onDown = (e: PointerEvent) => {
      if ((e.target as Element | null)?.closest("a, button, input, label")) return;
      if (code || broadcasting()) return;
      const c = canvas.getBoundingClientRect();
      const x = e.clientX - c.left;
      const y = e.clientY - c.top;
      if (x >= 0 && y >= 0 && x <= w && y <= h) startFlood(x, y);
    };
    const onRoomCode = (e: Event) => {
      // Taking the job tells the page to wait for done(); otherwise it moves on at once.
      if (!code && startCode((e as CustomEvent<RoomCodeDetail>).detail)) e.preventDefault();
    };
    const onLeave = () => {
      pointer = null;
    };
    const onScheme = () => {
      colors = readColors();
      if (reduced) draw();
    };

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    if (quietRef.current) observer.observe(quietRef.current);
    scheme.addEventListener("change", onScheme);
    resize();

    if (!reduced) {
      window.addEventListener("pointermove", onPointer, { passive: true });
      window.addEventListener("pointerdown", onDown, { passive: true });
      document.addEventListener("pointerleave", onLeave);
      window.addEventListener(ROOM_CODE_EVENT, onRoomCode);
      frame = requestAnimationFrame(tick);
    }

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      scheme.removeEventListener("change", onScheme);
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("pointerdown", onDown);
      document.removeEventListener("pointerleave", onLeave);
      window.removeEventListener(ROOM_CODE_EVENT, onRoomCode);
    };
  }, [quietRef]);

  return <canvas ref={canvasRef} className="stage__field" aria-hidden="true" />;
}
