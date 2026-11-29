/* Only physical addresses change. Model arrays retain their logical joint order. */
export function mirrorLegId(id, mirrored = false) {
  if (mirrored && id >= 10 && id <= 14) return id + 10;
  if (mirrored && id >= 20 && id <= 24) return id - 10;
  return id;
}

export function legIdsMirrored(state) {
  const runtime = state?.robot?.state?.leg_ids_mirrored;
  return typeof runtime === 'boolean' ? runtime : state?.servos?.leg_ids_mirrored === true;
}
