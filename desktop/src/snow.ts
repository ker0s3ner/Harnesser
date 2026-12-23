// Winter: flakes that settle along the bottom of the window and on the message box, and now and then
// a snowball that rolls off your last message. All drawn on one canvas that never takes a click.

const G = 900; // px/s², so a fall looks like a fall
const SNOW = "#f4f8fd";
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

type Flake = { x: number; y: number; r: number; v: number; sway: number };
type Bit = { x: number; y: number; vx: number; vy: number; r: number };
type Ball = {
  phase: "roll" | "tip" | "fall"; r: number; turn: number; speed: number;
  dx: number; // from the bubble's left edge while on it
  lean: number; // how far round the corner it has gone
  x: number; y: number; vx: number; vy: number; hits: number;
};

/** A drift: its depth in a row of columns, and the most each column will hold. */
function drift(columns: number, most: number, taper: number) {
  const cap = Array.from({ length: columns }, (_, i) => {
    const edge = Math.min(1, Math.min(i, columns - 1 - i) / taper);
    return most * Math.sqrt(edge) * (0.7 + 0.2 * Math.sin(i * 0.07) * Math.sin(i * 0.023 + 1) + 0.1 * Math.sin(i * 0.19 + 2));
  });
  const depth = Float32Array.from(cap, (c) => c * 0.2);
  return {
    depth,
    add(at: number, amount: number) {
      const mid = Math.round(at * (columns - 1));
      for (let d = -3; d <= 3; d++) {
        const i = mid + d;
        if (i >= 0 && i < columns) depth[i] = Math.min(cap[i], depth[i] + amount * (1 - Math.abs(d) / 4));
      }
    },
    at: (at: number) => depth[Math.max(0, Math.min(columns - 1, Math.round(at * (columns - 1))))],
    /** Snow too fine to see falling, so a drift builds in a minute or two. */
    settle(dt: number) {
      for (let n = 0; n < columns / 60; n++) this.add(Math.random(), dt * (0.6 + Math.random()));
    },
  };
}

export function startSnow(layer: HTMLElement): () => void {
  const canvas = document.createElement("canvas");
  layer.appendChild(canvas);
  const ink = canvas.getContext("2d")!;
  const ground = drift(360, 13, 1), ledge = drift(180, 9, 22);
  let width = 0, height = 0, scale = 0;
  const flake = (y: number): Flake => ({ x: Math.random() * width, y, r: 1.1 + Math.random() * 1.9, v: 22 + Math.random() * 30, sway: Math.random() * 7 });
  let flakes: Flake[] = [], bits: Bit[] = [], ball: Ball | null = null;
  let last = performance.now(), frame = 0, next = 4, clock = 0;

  const size = () => {
    const w = layer.clientWidth, h = layer.clientHeight, s = devicePixelRatio || 1;
    if (w === width && h === height && s === scale) return;
    width = w; height = h; scale = s;
    canvas.width = Math.round(w * s); canvas.height = Math.round(h * s);
    canvas.style.width = w + "px"; canvas.style.height = h + "px";
    if (!flakes.length && !still()) flakes = Array.from({ length: 80 }, () => flake(Math.random() * h));
  };
  const composer = () => {
    const box = document.querySelector<HTMLElement>("#conversation .composer");
    const r = box?.getBoundingClientRect();
    return r && r.width ? r : null;
  };
  const sent = () => [...document.querySelectorAll<HTMLElement>("#conversation .msg.user")].pop()?.getBoundingClientRect();
  const onLedge = (x: number, box: DOMRect | null) => !!box && x > box.left + 3 && x < box.right - 3;
  /** Where snow at x comes to rest, for something that was at `from`. */
  const floor = (x: number, from: number, box: DOMRect | null) => {
    if (onLedge(x, box)) {
      const top = box!.top + 1 - ledge.at((x - box!.left) / box!.width);
      if (from <= top + 2) return { y: top, on: ledge, at: (x - box!.left) / box!.width };
    }
    return { y: height - ground.at(x / width), on: ground, at: x / width };
  };

  const burst = (x: number, y: number, n: number, power: number) => {
    for (let i = 0; i < n; i++) bits.push({ x: x + (Math.random() - 0.5) * 8, y: y - 2, vx: (Math.random() - 0.5) * power, vy: -Math.random() * power * 0.8, r: 0.8 + Math.random() * 1.8 });
  };

  /** Sets a ball on your last message, if there is room for one to be seen. */
  const launch = () => {
    const a = sent(), box = composer();
    if (!a || !box || a.top < 56 || a.bottom > box.top - 20) return false;
    ball = { phase: "roll", r: 4.5, turn: 0, speed: 7, dx: Math.min(a.width - 16, 230), lean: 0, x: 0, y: 0, vx: 0, vy: 0, hits: 0 };
    return true;
  };

  const roll = (b: Ball, dt: number) => {
    const box = composer();
    if (b.phase !== "fall") {
      const a = sent();
      if (!a || a.top < 50 || (box && a.bottom > box.top)) { ball = null; return; }
      // leftwards: your message ends where the box does, so only that way does it land on it
      const corner = Math.min(14, a.height / 2), cx = a.left + corner, cy = a.top + corner;
      if (b.phase === "roll") {
        b.speed = Math.min(42, b.speed + 7 * dt); // slowly, picking up snow as it goes
        b.r = Math.min(9, b.r + b.speed * dt / 55);
        b.dx -= b.speed * dt;
        b.x = a.left + b.dx;
        b.y = a.top - b.r;
        if (b.x <= cx) b.phase = "tip";
      } else {
        // over the rounded corner: gravity pulls along the curve until it lets go
        const R = corner + b.r;
        b.speed += G * 0.35 * Math.sin(b.lean) * dt;
        b.lean += b.speed * dt / R;
        b.x = cx - R * Math.sin(b.lean);
        b.y = cy - R * Math.cos(b.lean);
        if (Math.cos(b.lean) <= (b.speed * b.speed) / (G * 0.35 * R) || b.lean > 1.2) {
          b.phase = "fall";
          b.vx = -b.speed * Math.cos(b.lean);
          b.vy = b.speed * Math.sin(b.lean);
        }
      }
      b.turn -= b.speed * dt / b.r;
      return;
    }
    const before = b.y + b.r;
    b.vy += G * dt;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.turn += b.vx * dt / b.r;
    const rest = floor(b.x, before, box);
    if (b.y + b.r < rest.y) return;
    b.y = rest.y - b.r;
    if (++b.hits < 2 && b.vy > 140) { // one soft bounce, shedding a little
      burst(b.x, rest.y, 7, 90);
      b.vy *= -0.22;
      b.vx = b.vx * 0.8 - 12;
      return;
    }
    burst(b.x, rest.y, 26, 170);
    rest.on.add(rest.at, 7);
    ball = null;
  };

  const heap = (d: ReturnType<typeof drift>, left: number, wide: number, base: number) => {
    const n = d.depth.length;
    ink.beginPath();
    ink.moveTo(left, base);
    for (let i = 0; i < n; i++) ink.lineTo(left + (i / (n - 1)) * wide, base - d.depth[i]);
    ink.lineTo(left + wide, base);
    ink.closePath();
    ink.fill();
  };
  const dot = (x: number, y: number, r: number) => { ink.beginPath(); ink.arc(x, y, r, 0, 7); ink.fill(); };

  const draw = (box: DOMRect | null) => {
    ink.setTransform(scale, 0, 0, scale, 0, 0);
    ink.clearRect(0, 0, width, height);
    ink.shadowColor = "#3c567840";
    ink.shadowBlur = 2;
    ink.fillStyle = SNOW;
    heap(ground, 0, width, height);
    if (box) heap(ledge, box.left + 9, box.width - 18, box.top + 1);
    ink.globalAlpha = 0.8;
    for (const f of flakes) dot(f.x, f.y, f.r);
    ink.globalAlpha = 1;
    for (const b of bits) dot(b.x, b.y, b.r);
    if (!ball) return;
    const { x, y, r, turn } = ball;
    const shade = ink.createRadialGradient(x - r / 3, y - r / 3, 1, x, y, r);
    shade.addColorStop(0.35, "#ffffff");
    shade.addColorStop(1, "#c6d6e8");
    ink.fillStyle = shade;
    dot(x, y, r);
    // specks of packed snow show it turning
    ink.fillStyle = "#b4c7de";
    ink.shadowBlur = 0;
    for (const [at, far, big] of [[0, 0.55, 0.2], [2.2, 0.4, 0.13], [4, 0.65, 0.1]]) dot(x + Math.cos(turn + at) * r * far, y + Math.sin(turn + at) * r * far, r * big);
  };

  const step = (now: number) => {
    frame = requestAnimationFrame(step);
    const dt = Math.min(0.05, (now - last) / 1000);
    if (dt < 1 / 70) return; // no more than the eye needs on fast screens
    last = now;
    clock += dt;
    size();
    const box = composer();
    for (let i = 0; i < flakes.length; i++) {
      const f = flakes[i], before = f.y;
      f.y += f.v * dt;
      f.x += Math.sin(clock * 0.8 + f.sway) * 11 * dt;
      const rest = floor(f.x, before, box);
      if (f.y >= rest.y) { rest.on.add(rest.at, f.r * 0.35); flakes[i] = flake(-4); }
    }
    bits = bits.filter((b) => {
      const before = b.y;
      b.vy += G * 0.6 * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      const rest = floor(b.x, before, box);
      if (b.vy < 0 || b.y < rest.y) return true;
      rest.on.add(rest.at, b.r * 0.4);
      return false;
    });
    if (flakes.length) { ground.settle(dt); if (box) ledge.settle(dt); }
    if (ball) roll(ball, dt);
    else if (flakes.length && clock > next) next = clock + (launch() ? 20 : 2);
    draw(box);
  };

  size();
  // with motion turned down the drifts just sit there, following the box
  if (still()) {
    const rest = () => { size(); draw(composer()); };
    const timer = window.setInterval(rest, 500);
    rest();
    return () => { clearInterval(timer); canvas.remove(); };
  }
  frame = requestAnimationFrame(step);
  return () => { cancelAnimationFrame(frame); canvas.remove(); };
}
