/*
 * Wegweiser – Schrittzählung & Drehungserkennung (Prototyp)
 * Nutzt nur die Bewegungssensoren des Handys (kein GPS, keine Funkbaken):
 *  - Beschleunigungssensor -> Schritte
 *  - Gyroskop (um die Schwerkraft-Achse projiziert) -> Abbiegen links/rechts
 * Die App rechnet daraus den Fortschritt entlang der bekannten Route.
 */
(function () {
  'use strict';
  let running = false, cb = null, simTimer = null;
  // Schritt-Erkennung
  let base = 9.81, filt = 0, armed = true, lastStep = 0;
  // Schwerkraft (Tiefpass) und Drehung
  let gx = 0, gy = 0, gz = 9.81, lastT = 0, yawBuf = [], lastTurn = 0;
  const STEP_HI = 1.0, STEP_LO = 0.1, STEP_MIN_MS = 300;
  const TURN_DEG = 50, TURN_WIN_MS = 2600, TURN_GAP_MS = 2200;

  function onMotion(e) {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x == null) return;
    const now = performance.now();
    // --- Schritte: Ausschläge des Betrags um den gleitenden Mittelwert
    const mag = Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
    base = base * 0.97 + mag * 0.03;
    filt = filt * 0.6 + (mag - base) * 0.4;
    if (armed && filt > STEP_HI && now - lastStep > STEP_MIN_MS) {
      armed = false; lastStep = now;
      cb && cb.step && cb.step();
    } else if (!armed && filt < STEP_LO) armed = true;
    // --- Schwerkraftrichtung (für „Drehung um die Hochachse“, egal wie das Handy gehalten wird)
    gx = gx * 0.92 + a.x * 0.08; gy = gy * 0.92 + a.y * 0.08; gz = gz * 0.92 + a.z * 0.08;
    const r = e.rotationRate;
    if (r && r.alpha != null && lastT) {
      const dt = Math.min(0.2, (now - lastT) / 1000);
      const gl = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
      // rotationRate: alpha = um z, beta = um x, gamma = um y (Grad/s)
      const yawRate = ((r.beta || 0) * gx + (r.gamma || 0) * gy + (r.alpha || 0) * gz) / gl;
      yawBuf.push([now, yawRate * dt]);
    }
    lastT = now;
    while (yawBuf.length && now - yawBuf[0][0] > TURN_WIN_MS) yawBuf.shift();
    const sum = yawBuf.reduce((s, v) => s + v[1], 0);
    if (Math.abs(sum) > TURN_DEG && now - lastTurn > TURN_GAP_MS) {
      lastTurn = now; yawBuf = [];
      cb && cb.turn && cb.turn(sum);
    }
  }

  // iOS verlangt eine Erlaubnis – muss direkt in einem Tipp (Klick) aufgerufen werden
  function requestPermission() {
    const D = window.DeviceMotionEvent;
    if (!D) return Promise.resolve(false);
    if (typeof D.requestPermission === 'function') {
      return D.requestPermission().then((r) => r === 'granted').catch(() => false);
    }
    return Promise.resolve(true);
  }

  function start(callbacks, opts) {
    stop();
    cb = callbacks; running = true;
    base = 9.81; filt = 0; armed = true; lastStep = 0; yawBuf = []; lastTurn = performance.now(); lastT = 0;
    if (opts && opts.sim) {
      // Simulation zum Testen am Computer: ~1,7 Schritte/s; Abbiegen meldet die App selbst
      simTimer = setInterval(() => cb && cb.step && cb.step(), 600);
      return;
    }
    window.addEventListener('devicemotion', onMotion);
  }
  function stop() {
    running = false; cb = null;
    window.removeEventListener('devicemotion', onMotion);
    if (simTimer) { clearInterval(simTimer); simTimer = null; }
  }
  // Ob überhaupt Bewegungsdaten ankommen (manche Geräte/Browser liefern keine)
  function probe(ms) {
    return new Promise((res) => {
      let got = false;
      const h = (e) => { if (e.accelerationIncludingGravity && e.accelerationIncludingGravity.x != null) got = true; };
      window.addEventListener('devicemotion', h);
      setTimeout(() => { window.removeEventListener('devicemotion', h); res(got); }, ms || 1200);
    });
  }

  window.KWPdr = { requestPermission, start, stop, probe, get running() { return running; } };
})();
