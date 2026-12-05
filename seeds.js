/**
 * seeds.js — Deterministic Seeded Level Generator (Track 1)
 *
 * Uses Mulberry32 PRNG to produce reproducible, matched-difficulty obstacle
 * sequences for KTH DT2140 "Feel and Hear the Obstacle".
 *
 * Difficulty matching across seed_1..seed_4:
 *   - Identical duration (120,000 ms; practice = 60,000 ms)
 *   - Identical obstacle speed (0.36 normalized screen-heights / sec)
 *   - Identical obstacle count (40 per 120s run; 20 per 60s practice)
 *   - Identical Clear / Foggy block alternation (15s Clear / 15s Foggy)
 *   - Balanced 5 obstacles per 15s block (20 Clear + 20 Foggy in formal seeds)
 *   - Guaranteed minimum inter-obstacle spacing (>= 2100 ms) so warning windows
 *     (<= 1500 ms) never overlap and every obstacle has an unambiguous t0 & RT.
 */

export const OBSTACLE_SPEED = 0.36;          // Normalized screen-heights per second
export const PLAYER_Y = 0.80;                // Fixed normalized player vertical position
export const PLAYER_HALF_H = 0.025;          // Normalized half-height of player hitbox
export const OBSTACLE_HALF_H = 0.028;        // Normalized half-height of obstacle hitbox
export const HIT_CONTACT_Y = PLAYER_Y - (PLAYER_HALF_H + OBSTACLE_HALF_H); // 0.747
export const SPAWN_Y = -OBSTACLE_HALF_H;     // -0.028 (just above top edge)

// Travel time from SPAWN_Y to HIT_CONTACT_Y (in ms)
export const TRAVEL_TO_CONTACT_MS = ((HIT_CONTACT_Y - SPAWN_Y) / OBSTACLE_SPEED) * 1000;

export const BLOCK_DURATION_MS = 15000;      // 15s Clear / 15s Foggy alternating blocks
export const FOG_FADE_MS = 1500;             // 1.5s smooth alpha fade transition
export const OBSTACLES_PER_BLOCK = 5;        // 5 obstacles per 15s block -> 40 per 120s
export const MIN_INTER_OBSTACLE_MS = 2100;   // Strictly > 1500ms warning window

/**
 * Preset seed definitions.
 */
export const SEED_PRESETS = {
  practice: {
    seedId: "practice",
    label: "Practice (60s · 20 obstacles)",
    numericSeed: 214000,
    runDurationMs: 60000,
    numBlocks: 4
  },
  seed_1: {
    seedId: "seed_1",
    label: "Seed 1 (120s · 40 obstacles)",
    numericSeed: 214001,
    runDurationMs: 120000,
    numBlocks: 8
  },
  seed_2: {
    seedId: "seed_2",
    label: "Seed 2 (120s · 40 obstacles)",
    numericSeed: 214002,
    runDurationMs: 120000,
    numBlocks: 8
  },
  seed_3: {
    seedId: "seed_3",
    label: "Seed 3 (120s · 40 obstacles)",
    numericSeed: 214003,
    runDurationMs: 120000,
    numBlocks: 8
  },
  seed_4: {
    seedId: "seed_4",
    label: "Seed 4 (120s · 40 obstacles)",
    numericSeed: 214004,
    runDurationMs: 120000,
    numBlocks: 8
  }
};

/**
 * Mulberry32 deterministic 32-bit PRNG.
 * @param {number} seed
 * @returns {() => number} Function returning uniform float in [0, 1)
 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Fisher-Yates shuffle using a provided PRNG.
 * @template T
 * @param {T[]} arr
 * @param {() => number} rand
 * @returns {T[]}
 */
function shuffleInPlace(arr, rand) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Generate a balanced lane sequence for a block of `count` obstacles,
 * avoiding >2 consecutive obstacles in the same lane where possible.
 * @param {number} count
 * @param {() => number} rand
 * @param {number} prevLane
 * @param {number} prevStreak
 * @param {number} blockIndex
 * @returns {{ lanes: number[], lastLane: number, lastStreak: number }}
 */
function generateBlockLanes(count, rand, prevLane, prevStreak, blockIndex) {
  // For count = 5, alternate 3:2 and 2:3 across blocks so total 0s and 1s are equal
  const numZeros = blockIndex % 2 === 0 ? Math.ceil(count / 2) : Math.floor(count / 2);
  const numOnes = count - numZeros;
  const base = [
    ...Array(numZeros).fill(0),
    ...Array(numOnes).fill(1)
  ];

  // Try up to 16 shuffles to avoid >2 consecutive same-lane obstacles
  let best = base.slice();
  for (let attempt = 0; attempt < 16; attempt++) {
    const candidate = shuffleInPlace(base.slice(), rand);
    let lane = prevLane;
    let streak = prevStreak;
    let valid = true;

    for (const nextLane of candidate) {
      if (nextLane === lane) {
        streak += 1;
        if (streak > 2) {
          valid = false;
          break;
        }
      } else {
        lane = nextLane;
        streak = 1;
      }
    }

    best = candidate;
    if (valid) break;
  }

  let lastLane = prevLane;
  let lastStreak = prevStreak;
  for (const l of best) {
    if (l === lastLane) {
      lastStreak += 1;
    } else {
      lastLane = l;
      lastStreak = 1;
    }
  }

  return { lanes: best, lastLane, lastStreak };
}

/**
 * Generates the complete deterministic level descriptor for a given seedId.
 *
 * Each obstacle carries:
 *   - id: 1-based integer ID
 *   - lane: 0 (left) or 1 (right)
 *   - speed: normalized screen-heights per second
 *   - spawnTimeMs: elapsed trial time when obstacle enters at SPAWN_Y
 *   - contactTimeMs: elapsed trial time when obstacle reaches HIT_CONTACT_Y
 *   - scheduledBlockState: "clear" | "foggy"
 *
 * @param {string} seedId - "practice" | "seed_1" | "seed_2" | "seed_3" | "seed_4"
 */
export function generateLevel(seedId) {
  const preset = SEED_PRESETS[seedId] || SEED_PRESETS.seed_1;
  const rand = mulberry32(preset.numericSeed);

  const obstacles = [];
  let nextId = 1;
  let lastContactTimeMs = -Infinity;
  let prevLane = -1;
  let prevStreak = 0;

  // Within each 15,000 ms block, schedule 5 obstacles whose contact times fall
  // cleanly after the 1.5s fog fade transition (from +2.6s to +13.8s in the block).
  // Slot centers: 2600, 5400, 8200, 11000, 13800 ms (spacing = 2800 ms).
  // Jitter: [-320, +320] ms -> minimum possible spacing = 2800 - 640 = 2160 ms (> 2100 ms).
  const SLOT_CENTERS_MS = [2600, 5400, 8200, 11000, 13800];
  const MAX_JITTER_MS = 320;

  for (let blockIdx = 0; blockIdx < preset.numBlocks; blockIdx++) {
    const blockStartMs = blockIdx * BLOCK_DURATION_MS;
    const scheduledBlockState = blockIdx % 2 === 0 ? "clear" : "foggy";

    const { lanes, lastLane, lastStreak } = generateBlockLanes(
      OBSTACLES_PER_BLOCK,
      rand,
      prevLane,
      prevStreak,
      blockIdx
    );
    prevLane = lastLane;
    prevStreak = lastStreak;

    for (let slotIdx = 0; slotIdx < OBSTACLES_PER_BLOCK; slotIdx++) {
      const jitter = (rand() * 2 - 1) * MAX_JITTER_MS;
      let contactTimeMs = blockStartMs + SLOT_CENTERS_MS[slotIdx] + jitter;

      // Guarantee spawnTimeMs >= 250ms so the player sees the first obstacle enter smoothly
      const minContactForSpawn = TRAVEL_TO_CONTACT_MS + 250;
      if (contactTimeMs < minContactForSpawn) {
        contactTimeMs = minContactForSpawn;
      }

      // Guarantee minimum safe spacing from previous obstacle
      if (contactTimeMs - lastContactTimeMs < MIN_INTER_OBSTACLE_MS) {
        contactTimeMs = lastContactTimeMs + MIN_INTER_OBSTACLE_MS;
      }

      // Guarantee obstacle resolves cleanly before runDurationMs
      const maxContactTime = preset.runDurationMs - 700;
      if (contactTimeMs > maxContactTime) {
        contactTimeMs = maxContactTime;
      }

      const spawnTimeMs = contactTimeMs - TRAVEL_TO_CONTACT_MS;
      lastContactTimeMs = contactTimeMs;

      obstacles.push({
        id: nextId++,
        lane: lanes[slotIdx],
        speed: OBSTACLE_SPEED,
        spawnTimeMs: Math.round(spawnTimeMs * 10) / 10,
        contactTimeMs: Math.round(contactTimeMs * 10) / 10,
        scheduledBlockState
      });
    }
  }

  return {
    seedId: preset.seedId,
    label: preset.label,
    runDurationMs: preset.runDurationMs,
    blockDurationMs: BLOCK_DURATION_MS,
    fogFadeMs: FOG_FADE_MS,
    obstacleSpeed: OBSTACLE_SPEED,
    obstacles
  };
}
