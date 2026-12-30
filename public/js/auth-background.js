/* Animated laundry background for iCleaners Auth pages (Login & Sign Up).
 * Scoped to body.auth-animated-bg; styles live in public/css/liquid-glass-theme.css. */
(() => {
  if (!document.body || !document.body.classList.contains('auth-animated-bg')) return;
  if (document.getElementById('authAnimFx')) return;

  const FALLBACK_LOGO = '/images/auth-bg-logo.png';
  const rawLogoAttr = (document.body.getAttribute('data-auth-bg-logo') || '').trim();
  const logoSrc = rawLogoAttr || FALLBACK_LOGO;

  document.body.insertAdjacentHTML('afterbegin', `
<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
  <path id="auth-hanger" d="M50 32V19Q58 17 58 10A8 8 0 0 0 42 10M50 32L18 45H82Z" fill="none" stroke="#015f01" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
  <g id="auth-shirt">
    <path fill="currentColor" d="M38 34L18 42Q12 45 11 53L4 112L17 115L25 72L24 142Q50 149 76 142L75 72L83 115L96 112L89 53Q88 45 82 42L62 34Q50 46 38 34Z"/>
    <path d="M38 34L44 52L50 42L56 52L62 34" fill="#fff" stroke="#0002"/>
    <path d="M50 58V132" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-dasharray="0 18"/>
  </g>
  <g id="auth-dress">
    <path fill="currentColor" d="M38 34L26 39Q34 56 36 74Q26 112 10 152Q50 165 90 152Q74 112 64 74Q66 56 74 39L62 34Q50 50 38 34Z"/>
    <path d="M36 74Q50 81 64 74M42 84L32 150M58 84L68 150" fill="none" stroke="#fff9" stroke-width="2"/>
  </g>
  <g id="auth-suit">
    <path fill="currentColor" d="M38 34L17 43Q11 46 10 55L5 128L19 130L26 76L23 148H77L74 76L81 130L95 128L90 55Q89 46 83 43L62 34Z"/>
    <path d="M39 34L50 74L61 34Q50 42 39 34Z" fill="#fff"/>
    <path d="M38 34L34 55L50 80L66 55L62 34M50 80V148" fill="none" stroke="#fff6" stroke-width="1.5"/>
  </g>
  <g id="auth-pants">
    <path fill="currentColor" d="M27 44H73L80 160H56L50 82L44 160H20Z"/>
    <path d="M28 53H72M38 62L32 154M62 62L68 154" stroke="#fff9" stroke-width="1.5"/>
  </g>
  <g id="auth-bag" stroke="#fff" stroke-linecap="round">
    <path d="M44 29Q18 32 9 45Q2 53 2 70V163Q50 172 98 163V70Q98 53 91 45Q82 32 56 29Z" fill="#fff" fill-opacity=".14" stroke-opacity=".7"/>
    <path d="M11 68V146M17 78V112" stroke-opacity=".75" stroke-width="2"/>
  </g>
</defs></svg>

<div class="auth-anim-bg" aria-hidden="true">
  <div class="auth-anim-conveyor"></div>
  <div class="auth-anim-wave" style="--h:180px;--t:28s;--c:rgba(139,195,74,.25)"></div>
  <div class="auth-anim-wave" style="--h:135px;--t:19s;--c:rgba(67,160,71,.27)"></div>
  <div class="auth-anim-wave" style="--h:95px;--t:13s;--c:rgba(1,95,1,.34)"></div>
</div>
<div class="auth-anim-brand" aria-hidden="true">
  <i></i><i></i>
  <img id="authAnimBrandImg" alt="Green Process">
</div>
<canvas id="authAnimFx" aria-hidden="true"></canvas>
`);

  const brandImg = document.getElementById('authAnimBrandImg');
  if (brandImg) {
    let triedFallback = false;
    brandImg.onerror = () => {
      if (!triedFallback && brandImg.getAttribute('src') !== FALLBACK_LOGO) {
        triedFallback = true;
        brandImg.src = FALLBACK_LOGO;
      } else {
        brandImg.outerHTML = '<b>Green Process</b>';
      }
    };
    brandImg.src = logoSrc;
  }

  /* Garments on the overhead rail */
  const belt = document.querySelector('.auth-anim-conveyor');
  const clothes = [
    ['auth-shirt', '#8fc487', 1],
    ['auth-dress', '#b9da90'],
    ['auth-suit', '#1b2a55', 1],
    ['auth-pants', '#4d5052'],
    ['auth-shirt', '#f4f9f1'],
    ['auth-dress', '#015f01', 1],
  ];
  const rack = Array(Math.max(1, Math.ceil(innerWidth / 940))).fill(clothes).flat();
  const setMarkup =
    '<div class="auth-anim-set">' +
    rack
      .map(
        ([id, color, bag], i) =>
          `<svg class="auth-anim-g" viewBox="0 0 100 170" style="color:${color};--d:${-i * 1.3}s;--t:${3.6 + (i % 3) * 0.5}s">` +
          `<use href="#auth-hanger"/><use href="#${id}"/>${bag ? '<use href="#auth-bag"/>' : ''}</svg>`
      )
      .join('') +
    '</div>';
  if (belt) {
    belt.innerHTML = setMarkup + setMarkup;
    const setBeltDuration = () => {
      if (belt.firstChild && belt.firstChild.offsetWidth > 0) {
        belt.style.animationDuration = belt.firstChild.offsetWidth / 24 + 's';
      }
    };
    setBeltDuration();
    addEventListener('load', setBeltDuration);
  }

  /* Soap bubbles canvas */
  const cv = document.getElementById('authAnimFx');
  if (!cv) return;
  const c = cv.getContext('2d');
  if (!c) return;

  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let W = innerWidth;
  let H = innerHeight;
  let list = [];
  let pops = [];
  let mx = -999;
  let my = -999;
  let lx = 0;
  let ly = 0;
  let last = 0;

  const rnd = (a, b) => a + Math.random() * (b - a);
  const wanted = () => Math.min(24, Math.round(W / 60));

  function fit() {
    const r = Math.min(devicePixelRatio || 1, 2);
    W = innerWidth;
    H = innerHeight;
    cv.width = W * r;
    cv.height = H * r;
    c.setTransform(r, 0, 0, r, 0, 0);
  }

  // Draw one glossy bubble sprite once, then reuse for smooth 60fps rendering
  const sprite = document.createElement('canvas');
  const s = sprite.getContext('2d');
  sprite.width = sprite.height = 320;
  s.scale(2, 2);

  function glow(x, y, radius, stops) {
    const g = s.createRadialGradient(x, y, 0, x, y, radius);
    stops.forEach(([at, col]) => g.addColorStop(at, col));
    s.fillStyle = g;
    s.beginPath();
    s.arc(80, 80, 78, 0, 7);
    s.fill();
  }
  glow(80, 80, 78, [[0, '#ffffff00'], [0.6, '#66bb6a14'], [0.9, '#66bb6a55'], [1, '#ffffffdd']]);
  glow(110, 112, 46, [[0, '#cdeb7866'], [1, '#cdeb7800']]);
  glow(52, 46, 24, [[0, '#ffffff'], [0.4, '#ffffffcc'], [1, '#ffffff00']]);
  s.strokeStyle = '#4ca05066';
  s.lineWidth = 2;
  s.beginPath();
  s.arc(80, 80, 77, 0, 7);
  s.stroke();
  s.strokeStyle = '#ffffffcc';
  s.lineWidth = 4;
  s.lineCap = 'round';
  s.beginPath();
  s.arc(80, 80, 66, 0.25, 1.15);
  s.stroke();

  /* Logo inside bubbles */
  const logo = new Image();
  let logoFallbackTried = false;
  logo.onload = () => {
    if (calm) requestAnimationFrame(frame);
  };
  logo.onerror = () => {
    if (!logoFallbackTried && logoSrc !== FALLBACK_LOGO) {
      logoFallbackTried = true;
      logo.src = FALLBACK_LOGO;
    }
  };
  logo.src = logoSrc;

  // Soft white core keeps the logo readable on both Light and Dark themes
  const core = document.createElement('canvas');
  const cc = core.getContext('2d');
  core.width = core.height = 320;
  const milk = cc.createRadialGradient(160, 160, 0, 160, 160, 156);
  [[0, '#ffffffe6'], [0.75, '#ffffffbb'], [1, '#ffffff18']].forEach(([at, col]) => milk.addColorStop(at, col));
  cc.fillStyle = milk;
  cc.beginPath();
  cc.arc(160, 160, 156, 0, 7);
  cc.fill();

  const LOGO_EVERY = 25; // 1 logo bubble in every 25
  let made = 0;
  const logoSize = () => (W < 480 ? rnd(36, 46) : rnd(50, 70));

  function getCardHalfWidth() {
    const card = document.querySelector('.auth-glass-card, .auth-signup-card');
    if (card && card.offsetWidth > 0) {
      return Math.min(card.offsetWidth / 2 + 12, W * 0.36);
    }
    return 220;
  }

  function add(x, y, r, vx = 0, vy = 0, life = 0) {
    if (list.length >= 220) return;
    const logoHere = made++ % LOGO_EVERY === 0 ? 1 : 0;
    const b = {
      x,
      y,
      vx,
      vy,
      logo: logoHere,
      age: 0,
      p: rnd(0, 7),
      r: logoHere ? logoSize() : r,
      life: logoHere && life ? life + 1.5 : life,
      up: logoHere ? rnd(20, 34) : 14 + r * 1.3,
    };
    // Drifting logo bubbles stay at the sides, clear of the centre auth card
    const side = W / 2 - getCardHalfWidth();
    if (logoHere && !life && side > b.r * 2) {
      b.x = rnd(b.r, side - b.r);
      if (Math.random() < 0.5) b.x = W - b.x;
    }
    list.push(b);
  }

  function pop(b) {
    b.dead = true;
    pops.push({ x: b.x, y: b.y, r: b.r, age: 0 });
  }

  function frame(t) {
    const dt = Math.min((t - last) / 1000, 0.05);
    last = t;
    c.clearRect(0, 0, W, H);
    let ambient = 0;
    list.sort((a, b) => a.logo - b.logo); // logo bubbles are drawn in front

    for (const b of list) {
      if (b.dead) continue;
      b.age += dt;
      const dx = b.x - mx;
      const dy = b.y - my;
      const dist = Math.hypot(dx, dy);
      if (dist > 0 && dist < 100) {
        const f = ((100 - dist) * 6 * dt) / dist;
        b.vx += dx * f;
        b.vy += dy * f;
      }
      const drag = Math.exp(-2.2 * dt);
      b.vx *= drag;
      b.vy *= drag;
      b.x += (b.vx + Math.sin(b.age * 1.4 + b.p) * 11) * dt;
      b.y += (b.vy - b.up) * dt;

      if (b.life) {
        if (b.age > b.life) {
          pop(b);
          continue;
        }
      } else {
        ambient++;
        if (b.y < -b.r) b.dead = true;
      }

      const k = Math.min(1, b.age * 4);
      const wob = Math.sin(b.age * 3 + b.p) * 0.035;
      const d = b.r * (1 + k);
      c.globalAlpha = k;
      const w = d * (1 + wob);
      const h = d * (1 - wob);
      const left = b.x - w / 2;
      const top = b.y - h / 2;

      if (b.logo && logo.complete && logo.naturalWidth) {
        c.drawImage(core, left, top, w, h);
        const f = (d * 0.78) / Math.max(logo.naturalWidth, logo.naturalHeight);
        const lw = logo.naturalWidth * f;
        const lh = logo.naturalHeight * f;
        c.save();
        c.translate(b.x, b.y + Math.sin(b.age * 1.1 + b.p) * b.r * 0.05);
        c.rotate(Math.sin(b.age * 0.8 + b.p) * 0.08);
        c.drawImage(logo, -lw / 2, -lh / 2, lw, lh);
        c.restore();
      }
      c.drawImage(sprite, left, top, w, h);
      if (b.logo) {
        c.fillStyle = '#ffffff70';
        c.beginPath();
        c.ellipse(b.x - b.r * 0.34, b.y - b.r * 0.56, b.r * 0.34, b.r * 0.15, -0.55, 0, 7);
        c.fill();
      }
    }

    list = list.filter((b) => !b.dead);
    pops = pops.filter((p) => (p.age += dt) < 0.35);

    for (const p of pops) {
      const k = p.age / 0.35;
      c.globalAlpha = 1 - k;
      c.strokeStyle = c.fillStyle = '#7cc576';
      c.lineWidth = 1.5;
      c.beginPath();
      c.arc(p.x, p.y, p.r * (1 + k * 0.5), 0, 7);
      c.stroke();
      for (let i = 0; i < 6; i++) {
        c.beginPath();
        c.arc(p.x + Math.cos(i) * p.r * (1 + k), p.y + Math.sin(i) * p.r * (1 + k), 2 * (1 - k), 0, 7);
        c.fill();
      }
    }

    if (ambient < wanted()) add(rnd(0, W), H + 75, rnd(7, 34));
    if (!calm) requestAnimationFrame(frame);
  }

  fit();
  for (let i = 0; i < wanted(); i++) {
    add(rnd(0, W), rnd(0, H), rnd(7, 34));
    list[i].age = 1;
  }
  requestAnimationFrame(frame);
  addEventListener('resize', () => {
    fit();
    if (calm) requestAnimationFrame(frame);
  });

  if (!calm) {
    // Forms, cards, dropdowns, modals, and controls are skipped so normal interactions are unaffected
    const skip = '.auth-glass-card,.auth-signup-card,.card,.auth-top-controls,.dropdown-menu,.select2-container,.vscomp-ele,.vscomp-dropbox-wrapper,.flatpickr-calendar,.modal,a,button,input,select,textarea,label,form';
    addEventListener('pointerdown', (e) => {
      if (e.target && e.target.closest && e.target.closest(skip)) return;
      lx = e.clientX;
      ly = e.clientY;
      const hit = list.find((b) => Math.hypot(b.x - lx, b.y - ly) < b.r + 4);
      if (hit) return pop(hit);
      for (let i = 0; i < 14; i++) {
        const a = rnd(0, 6.28);
        const v = rnd(60, 320);
        add(lx, ly, rnd(5, 24), Math.cos(a) * v, Math.sin(a) * v, rnd(1.6, 3.6));
      }
    });
    addEventListener('pointermove', (e) => {
      const x = e.clientX;
      const y = e.clientY;
      if (e.pointerType === 'mouse') {
        mx = x;
        my = y;
      }
      if (e.buttons && !(e.target && e.target.closest && e.target.closest(skip)) && Math.hypot(x - lx, y - ly) > 28) {
        add(x, y, rnd(5, 16), rnd(-30, 30), rnd(-30, 30), rnd(1.2, 2.6));
        lx = x;
        ly = y;
      }
    });
    document.documentElement.addEventListener('pointerleave', () => {
      mx = my = -999;
    });
  }
})();
