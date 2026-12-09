// The sand solver's two hottest loops, compiled to WebAssembly (see sand.ts and
// scripts/build-sand-kernel.mjs): gathering the contact pairs (with the
// pre-stabilisation of leftover overlap) and the particle-pair Gauss-Seidel pass.
//
// They mirror the TypeScript they replaced operation for operation, in double
// precision and in the same order, so the simulation is the same to the last bit;
// compiled they run about three times faster than the JIT manages.
//
// No libc: every array lives in the module's memory, laid out by SandSim, and is
// passed in by address.

typedef unsigned char u8;

#define AWAKE 1

// Every pair within reach, (i, o, share of the correction i takes); see
// SandSim.gatherPairs for the rules. Pairs past `cap` are still pre-stabilised but not
// stored; the return value is the full count, so the caller can make room for the
// next step.
int sand_gather(double *qx, double *qy, double *qz, double *qox, double *qoy, double *qoz,
                const u8 *qst, const int *kKey, const int *cStart, const int *cEnd,
                const int *rows, const int *kAct, int nLive, int nAct,
                int *pairA, int *pairB, float *pairW, int cap,
                double reach2, double d0, double hScale, double massSpread,
                double upX, double upY, double upZ) {
  const double d02 = d0 * d0;
  int n = 0;
  const int half = 2 * nAct > nLive;
  const int outer = half ? nLive : nAct;
  // rows[] runs (dy, dz) = (−1,−1) (0,−1) (1,−1) (−1,0) (0,0) (1,0) (−1,1) (0,1) (1,1):
  // own row is 4, the forward rows are 5…8.
  const int r0 = half ? 4 : 0;
  for (int a = 0; a < outer; a++) {
    const int k = half ? a : kAct[a];
    const int sk = qst[k];
    const int key = kKey[k];
    const double xk = qx[k];
    const double yk = qy[k];
    const double zk = qz[k];
    for (int r = r0; r < 9; r++) {
      const int base = key + rows[r];
      // The run of cells base − 1 … base + 1 is contiguous in packed order.
      const int s0 = cStart[base - 1];
      const int s1 = cStart[base];
      const int s2 = cStart[base + 1];
      int start = s0 >= 0 ? s0 : s1 >= 0 ? s1 : s2;
      if (start < 0) continue;
      const int end = s2 >= 0 ? cEnd[base + 1] : s1 >= 0 ? cEnd[base] : cEnd[base - 1];
      if (half && r == 4) start = k + 1;
      for (int j = start; j < end; j++) {
        const int sj = qst[j];
        if (half) {
          if (sk != AWAKE && sj != AWAKE) continue;
        } else if (j == k || (sj == AWAKE && j < k)) continue; // awake pairs once
        const double dx = xk - qx[j];
        const double dy = yk - qy[j];
        const double dz = zk - qz[j];
        if (dx * dx + dy * dy + dz * dz >= reach2) continue;
        int i = k;
        int o = j;
        double wi = 1;
        if (sk != AWAKE) {
          i = j;
          o = k;
        } else if (sj == AWAKE) {
          const double h = (dx * upX + dy * upY + dz * upZ) * hScale;
          wi = 0.5 + (h > 1 ? 1 : h < -1 ? -1 : h) * massSpread;
        }
        if (n < cap) {
          pairA[n] = i;
          pairB[n] = o;
          pairW[n] = (float)wi;
        }
        n++;
        // Pre-stabilisation: leftover overlap at the start positions is pushed apart,
        // moving start and prediction together.
        const double ex = qox[i] - qox[o];
        const double ey = qoy[i] - qoy[o];
        const double ez = qoz[i] - qoz[o];
        const double e2 = ex * ex + ey * ey + ez * ez;
        if (e2 < d02 && e2 > 1e-12) {
          const double e = __builtin_sqrt(e2);
          const double pen = (d0 - e) / e;
          const double cx = ex * pen;
          const double cy = ey * pen;
          const double cz = ez * pen;
          qox[i] += cx * wi;
          qoy[i] += cy * wi;
          qoz[i] += cz * wi;
          qx[i] += cx * wi;
          qy[i] += cy * wi;
          qz[i] += cz * wi;
          if (qst[o] == AWAKE) {
            const double wo = 1 - wi;
            qox[o] -= cx * wo;
            qoy[o] -= cy * wo;
            qoz[o] -= cz * wo;
            qx[o] -= cx * wo;
            qy[o] -= cy * wo;
            qz[o] -= cz * wo;
          }
        }
      }
    }
  }
  return n;
}

// One Gauss-Seidel pass over the pairs, in gather order; see SandSim.solvePairs.
// `apart` holds, per packed index, the direction (already 1 mm long) used when a pair
// sits exactly on top of each other.
//
// (Visiting the pairs as four interleaved streams ran this pass about a third faster,
// since consecutive pairs share a grain and each correction waits on the last. But the
// changed order left more slow grains after a disturbance: over 600 quakes, 16 took
// over 3 s to sleep and one over 4 s, against 10 and none in gather order. The README's
// sand notes have the details.)
void sand_solve_pairs(double *qx, double *qy, double *qz, const double *qox, const double *qoy,
                      const double *qoz, const u8 *qst, const int *pairA, const int *pairB,
                      const float *pairW, int nPairs, const double *apart, double d0, double mu) {
  const double d02 = d0 * d0;
  for (int c = 0; c < nPairs; c++) {
    const int i = pairA[c];
    const int j = pairB[c];
    double dx = qx[i] - qx[j];
    double dy = qy[i] - qy[j];
    double dz = qz[i] - qz[j];
    const double dist2 = dx * dx + dy * dy + dz * dz;
    if (dist2 >= d02) continue;
    double dist = __builtin_sqrt(dist2);
    if (dist < 1e-6) {
      // Exactly on top of each other: separate along a fixed, index-dependent direction.
      dx = apart[3 * i];
      dy = apart[3 * i + 1];
      dz = apart[3 * i + 2];
      dist = __builtin_sqrt(dx * dx + dy * dy + dz * dz);
    }
    const double inv = 1 / dist;
    const double nx = dx * inv;
    const double ny = dy * inv;
    const double nz = dz * inv;
    const double pen = d0 - dist;
    const int jAwake = qst[j] == AWAKE;
    const double wi = pairW[c];
    // Friction: tangential part of the relative displacement this step.
    double tx = qx[i] - qox[i];
    double ty = qy[i] - qoy[i];
    double tz = qz[i] - qoz[i];
    if (jAwake) {
      tx -= qx[j] - qox[j];
      ty -= qy[j] - qoy[j];
      tz -= qz[j] - qoz[j];
    }
    const double tn = tx * nx + ty * ny + tz * nz;
    tx -= tn * nx;
    ty -= tn * ny;
    tz -= tn * nz;
    const double tl2 = tx * tx + ty * ty + tz * tz;
    const double lim = mu * pen;
    const double f = tl2 <= lim * lim ? 1 : lim / __builtin_sqrt(tl2);
    // Total correction of i relative to j: out along n, back along the slide.
    const double cx = nx * pen - tx * f;
    const double cy = ny * pen - ty * f;
    const double cz = nz * pen - tz * f;
    qx[i] += cx * wi;
    qy[i] += cy * wi;
    qz[i] += cz * wi;
    if (jAwake) {
      const double wj = 1 - wi;
      qx[j] -= cx * wj;
      qy[j] -= cy * wj;
      qz[j] -= cz * wj;
    }
  }
}
